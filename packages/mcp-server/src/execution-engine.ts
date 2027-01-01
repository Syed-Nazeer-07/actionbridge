import { randomUUID } from 'node:crypto';
import { and, eq, gt, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  actionApprovals,
  executionLogs,
  idempotencyKeys,
  mcpEndpoints,
  mcpAccessTokens,
  providerConnections,
  toolPolicies,
  users,
  type AppDatabase,
} from '@actionbridge/db';
import {
  hasRequiredScopes,
  ProviderRegistry,
  TokenManager,
} from '@actionbridge/providers';
import {
  AppError,
  hashArguments,
  hashToken,
  isCustomProvider,
  parseKeyringFromEnv,
  redactSecrets,
  redactString,
  toSafeErrorPayload,
  type ExecutionLogStatus,
  type ExecutionSource,
  type KeyringConfig,
  type ProviderId,
} from '@actionbridge/shared';
import { registryFor, type RemoteFetch } from './custom-servers.js';
import { createHttpAdapter, savedKeyFingerprint } from './http-tool.js';
import { ApprovalNotices } from './approval-notices.js';
import { InMemoryToolRateLimiter } from './rate-limiter.js';

export interface ExecuteToolParams {
  userId: string;
  toolName: string;
  expectedProvider?: ProviderId;
  rawArguments: Record<string, unknown>;
  source: ExecutionSource;
  endpointId?: string;
  mcpTokenId?: string;
  workflowRunId?: string;
  correlationId?: string;
  skipApprovalGate?: boolean;
  workflowWriteAuthorized?: boolean;
  /** Internal only. What the person approved; the call is refused unless it still matches at dispatch. */
  approvedHash?: string;
  /** Internal only. The caller must stop automatic retries past this boundary. */
  onWriteBoundary?: () => void;
}

export interface ExecuteToolResult {
  ok: true;
  toolName: string;
  provider: ProviderId;
  durationMs: number;
  data: unknown;
  approvalId?: string;
  idempotentReplay?: boolean;
  correlationId: string;
}

function summarizeForLog(value: unknown, maxBytes = 8192): Record<string, unknown> {
  const redacted = redactSecrets(value);
  try {
    const serialized = JSON.stringify(redacted);
    if (serialized.length <= maxBytes) {
      return typeof redacted === 'object' && redacted !== null && !Array.isArray(redacted)
        ? (redacted as Record<string, unknown>)
        : { value: redacted };
    }
    return {
      truncated: true,
      bytes: serialized.length,
      preview: serialized.slice(0, maxBytes),
    };
  } catch {
    return { unserializable: true };
  }
}

// Approvals are stored with their full arguments, so each account gets a bounded share.
const MAX_APPROVAL_BYTES = 256 * 1024;
const MAX_PENDING_APPROVALS = 50;
const MAX_APPROVAL_BYTES_PER_DAY = 20 * 1024 * 1024;

// What a person approves. Secrets are hidden, but unlike a log entry it is never cut short:
// the approval covers every byte of the arguments, so all of them must be reviewable.
// Arguments too large for that are refused.
function previewForApproval(args: Record<string, unknown>): Record<string, unknown> {
  // Measured before redaction, which could otherwise shrink a large hidden field under the limit.
  if (Buffer.byteLength(JSON.stringify(args)) > MAX_APPROVAL_BYTES) {
    throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 413,
      safeMessage: 'These arguments are too large to review (limit 256 KB). Send a smaller request.' });
  }
  return redactSecrets(args);
}

export class ToolExecutionEngine {
  private readonly db: AppDatabase;
  private readonly registry: ProviderRegistry;
  /** The registry plus the HTTP step, which only automations may call. */
  private readonly workflowRegistry: ProviderRegistry;
  private readonly tokenManager: TokenManager;
  private readonly rateLimiter: InMemoryToolRateLimiter;
  private readonly fetchImpl: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;
  private readonly remoteFetch: RemoteFetch | undefined;
  readonly notices: ApprovalNotices;

  constructor(options: {
    db: AppDatabase;
    registry: ProviderRegistry;
    keyring?: KeyringConfig;
    tokenManager?: TokenManager;
    rateLimiter?: InMemoryToolRateLimiter;
    fetchImpl?: typeof fetch;
    env?: NodeJS.ProcessEnv;
    /** How to reach an account's own MCP servers. Defaults to the guarded public-HTTPS fetch. */
    remoteFetch?: RemoteFetch;
  }) {
    this.db = options.db;
    this.registry = options.registry;
    this.remoteFetch = options.remoteFetch;
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    const keyring = options.keyring ?? parseKeyringFromEnv(this.env);
    this.tokenManager =
      options.tokenManager ??
      new TokenManager({ keyring, fetchImpl: this.fetchImpl, env: this.env });
    this.rateLimiter = options.rateLimiter ?? new InMemoryToolRateLimiter();
    this.notices = new ApprovalNotices({ db: this.db, registry: this.registry, tokenManager: this.tokenManager, fetchImpl: this.fetchImpl, env: this.env });
    this.workflowRegistry = options.registry.extend([createHttpAdapter(options.db, keyring, options.remoteFetch)]);
  }

  // Side-effect-free, schema-validated preview for a persisted workflow write gate.
  async prepareWorkflowApproval(params: {userId:string;toolName:string;expectedProvider:ProviderId;rawArguments:Record<string,unknown>}): Promise<{
    argumentsHash:string;preview:Record<string,unknown>;summary:string;
  }> {
    const tool = this.workflowRegistry.getTool(params.toolName);
    if (!tool || tool.provider !== params.expectedProvider || tool.actionType !== 'write') {
      throw new AppError({code:'FORBIDDEN',statusCode:403,safeMessage:'Only registered non-destructive writes can use run approval.'});
    }
    const parsed = tool.inputSchema.safeParse(params.rawArguments);
    if (!parsed.success) throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Workflow approval input is invalid.'});
    const args = parsed.data as Record<string,unknown>;
    const [connection] = await this.db
      .select({ id: providerConnections.id, externalAccountId: providerConnections.externalAccountId })
      .from(providerConnections)
      .where(and(eq(providerConnections.userId, params.userId), eq(providerConnections.provider, tool.provider)))
      .limit(1);
    const { hash } = await this.workflowApproval(params.userId, tool, args, connection);
    return {
      argumentsHash:hash,
      preview:previewForApproval(args),
      summary:redactString(tool.summarizeAction(args)).slice(0,500),
    };
  }

  /**
   * What an automation approval covers: the call, and the account or saved key that would send it.
   * An approval given for one must not run with another.
   */
  private async workflowApproval(
    userId: string,
    tool: { name: string; provider: ProviderId },
    args: Record<string, unknown>,
    connection: { id: string; externalAccountId: string | null } | undefined,
  ): Promise<{ hash: string; savedKey: string | null }> {
    // The HTTP step has no account, only a key saved for the address it calls.
    const http = tool.provider === 'http';
    const savedKey = http && args.useKey === true ? await savedKeyFingerprint(this.db, userId, String(args.url)) : null;
    const hash = hashArguments({
      toolName: tool.name, provider: tool.provider, arguments: args,
      connectionId: http ? null : connection?.id ?? null,
      account: http ? null : connection?.externalAccountId ?? null,
      savedKey,
    });
    return { hash, savedKey };
  }

  async executeTool(params: ExecuteToolParams): Promise<ExecuteToolResult> {
    const startedAt = Date.now();
    const correlationId = params.correlationId ?? randomUUID();
    const registry = params.toolName.startsWith('mcp_')
      ? await registryFor(this.db, this.registry, params.userId, this.remoteFetch)
      : params.source === 'workflow' ? this.workflowRegistry : this.registry;
    const tool = registry.getTool(params.toolName);

    if (!tool) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: `Unknown tool "${params.toolName}".`,
      });
    }

    if (params.expectedProvider && params.expectedProvider !== tool.provider) {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Workflow action provider does not match its registered tool.' });
    }
    const adapter = registry.getProvider(tool.provider);
    if (!adapter) {
      throw new AppError({
        code: 'INTERNAL_ERROR',
        statusCode: 500,
        safeMessage: `Provider adapter for "${tool.provider}" is not registered.`,
      });
    }

    const rawArgs = params.rawArguments ?? {};
    const approvalIdRaw =
      typeof rawArgs._approvalId === 'string' && rawArgs._approvalId.trim()
        ? rawArgs._approvalId.trim()
        : undefined;
    const idempotencyKeyRaw =
      typeof rawArgs._idempotencyKey === 'string' && rawArgs._idempotencyKey.trim()
        ? rawArgs._idempotencyKey.trim()
        : undefined;

    const candidateArgs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawArgs)) {
      if (k !== '_approvalId' && k !== '_idempotencyKey') {
        candidateArgs[k] = v;
      }
    }

    const writeLog = async (logData: {
      status: ExecutionLogStatus;
      requestSummary?: Record<string, unknown>;
      responseSummary?: Record<string, unknown>;
      errorCode?: string;
      safeErrorMessage?: string;
      internalErrorDetails?: unknown;
      approvalId?: string;
    }) => {
      await this.db.insert(executionLogs).values({
        userId: params.userId,
        source: params.source,
        endpointId: params.endpointId ?? null,
        mcpTokenId: params.mcpTokenId ?? null,
        workflowRunId: params.workflowRunId ?? null,
        provider: tool.provider,
        toolName: tool.name,
        actionType: tool.actionType,
        status: logData.status,
        durationMs: Math.max(0, Date.now() - startedAt),
        requestSummary: logData.requestSummary ?? summarizeForLog(candidateArgs),
        responseSummary: logData.responseSummary ?? null,
        errorCode: logData.errorCode ?? null,
        safeErrorMessage: logData.safeErrorMessage
          ? redactString(logData.safeErrorMessage)
          : null,
        internalErrorDetails: logData.internalErrorDetails
          ? summarizeForLog(logData.internalErrorDetails)
          : null,
        approvalId: logData.approvalId ?? null,
        correlationId,
      });
    };

    let dispatchedWrite = false;
    let consumedApprovalId: string | undefined;
    try {
      // 1. Resolve endpoint & policy
      let endpoint: typeof mcpEndpoints.$inferSelect | undefined;
      if (params.endpointId) {
        const [ep] = await this.db
          .select()
          .from(mcpEndpoints)
          .where(
            and(eq(mcpEndpoints.id, params.endpointId), eq(mcpEndpoints.userId, params.userId))
          )
          .limit(1);
        if (!ep) {
          throw new AppError({
            code: 'FORBIDDEN',
            statusCode: 403,
            safeMessage: 'MCP endpoint does not exist or belongs to another account.',
          });
        }
        endpoint = ep;
        if (!endpoint.enabled) {
          throw new AppError({
            code: 'FORBIDDEN',
            statusCode: 403,
            safeMessage: 'This MCP endpoint is currently disabled.',
          });
        }
        if (
          !isCustomProvider(tool.provider) &&
          endpoint.allowedProviders.length > 0 &&
          !endpoint.allowedProviders.includes(tool.provider)
        ) {
          throw new AppError({
            code: 'FORBIDDEN',
            statusCode: 403,
            safeMessage: `Provider "${tool.provider}" is not permitted on this MCP endpoint.`,
          });
        }
      } else {
        const [defaultEp] = await this.db
          .select()
          .from(mcpEndpoints)
          .where(eq(mcpEndpoints.userId, params.userId))
          .limit(1);
        endpoint = defaultEp;
      }

      // 2. Re-read the credential rather than trusting a cached principal.
      // Serialize only the short per-token rate window update, never provider I/O.
      if (params.source === 'mcp') {
        if (!params.mcpTokenId || !params.endpointId) {
          throw new AppError({code:'FORBIDDEN',statusCode:403,safeMessage:'An authenticated MCP credential is required.'});
        }
        const tokenId = params.mcpTokenId;
        const endpointId = params.endpointId;
        await this.db.transaction(async (tx) => {
          const [credential] = await tx.select().from(mcpAccessTokens).where(and(
            eq(mcpAccessTokens.id,tokenId),eq(mcpAccessTokens.userId,params.userId),
            eq(mcpAccessTokens.endpointId,endpointId),
          )).for('update').limit(1);
          const now = new Date();
          if (!credential || credential.revokedAt || (credential.expiresAt && credential.expiresAt <= now)) {
            throw new AppError({code:'FORBIDDEN',statusCode:403,safeMessage:'MCP credential is unavailable or expired.'});
          }
          if (credential.allowedProviders.length && !credential.allowedProviders.includes(tool.provider)) {
            throw new AppError({code:'FORBIDDEN',statusCode:403,safeMessage:'Provider is not permitted for this MCP credential.'});
          }
          if (credential.allowedTools !== null && !credential.allowedTools.includes(tool.name)) {
            throw new AppError({code:'FORBIDDEN',statusCode:403,safeMessage:'Tool is not permitted for this MCP credential.'});
          }
          const hasWrite = credential.scopes.includes('mcp:tools') || credential.scopes.includes('mcp:write');
          const hasRead = hasWrite || credential.scopes.includes('mcp:read');
          if (tool.actionType === 'read' ? !hasRead : !hasWrite) {
            throw new AppError({code:'FORBIDDEN_SCOPE',statusCode:403,safeMessage:'MCP credential lacks the required scope.'});
          }
          if (credential.maxCallsPerMinute !== null) {
            const oldStart = credential.rateWindowStartedAt;
            const active = oldStart !== null && now.getTime() - oldStart.getTime() < 60_000;
            const count = active ? credential.rateWindowCount : 0;
            if (count >= credential.maxCallsPerMinute) {
              const retry = Math.max(1, Math.ceil((oldStart!.getTime() + 60_000 - now.getTime()) / 1000));
              throw new AppError({code:'RATE_LIMITED',statusCode:429,safeMessage:'Agent credential call limit reached.',retryable:true,retryAfterSeconds:retry});
            }
            await tx.update(mcpAccessTokens).set({
              rateWindowStartedAt: active ? oldStart : now,
              rateWindowCount: count + 1,
            }).where(eq(mcpAccessTokens.id,tokenId));
          }
        });
      }

      // 3. Tool policy lookup
      let policy: typeof toolPolicies.$inferSelect | undefined;
      if (endpoint) {
        const [p] = await this.db
          .select()
          .from(toolPolicies)
          .where(
            and(eq(toolPolicies.endpointId, endpoint.id), eq(toolPolicies.toolName, tool.name))
          )
          .limit(1);
        policy = p;
      }

      if (params.source === 'mcp' && (!policy || !policy.enabled)) {
        throw new AppError({
          code: 'FORBIDDEN',
          statusCode: 403,
          safeMessage: `Tool "${tool.name}" is disabled in your MCP endpoint policy.`,
        });
      }

      // 4. Per-user per-tool sliding-window rate limit
      const maxPerMinute = policy?.maxCallsPerMinute ?? 30;
      const rate = this.rateLimiter.checkAndRecord(params.userId, tool.name, maxPerMinute);
      if (!rate.allowed) {
        throw new AppError({
          code: 'RATE_LIMITED',
          statusCode: 429,
          safeMessage: `Rate limit exceeded for "${tool.name}". Retry in ${rate.retryAfterSeconds}s.`,
          retryable: true,
          retryAfterSeconds: rate.retryAfterSeconds,
        });
      }

      // 5. Zod input validation
      const parsed = tool.inputSchema.safeParse(candidateArgs);
      if (!parsed.success) {
        const issueText = parsed.error.issues
          .map((i: z.core.$ZodIssue) => `${i.path.join('.') || 'input'}: ${i.message}`)
          .join('; ');
        throw new AppError({
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          safeMessage: `Invalid arguments for "${tool.name}": ${issueText}`,
        });
      }
      const validatedArgs = parsed.data as Record<string, unknown>;
      const argsHash = hashArguments(validatedArgs);

      // 6. Load tenant-isolated provider connection and validate scopes.
      // The HTTP step has no account to connect; it looks up its own saved key.
      const isHttp = tool.provider === 'http';
      const [connection] = isHttp
        ? [{ id: 'http', status: 'connected' as const, scopes: [] as string[], externalAccountId: null }]
        : await this.db
          .select()
          .from(providerConnections)
          .where(
            and(
              eq(providerConnections.userId, params.userId),
              eq(providerConnections.provider, tool.provider)
            )
          )
          .limit(1);

      if (!connection || connection.status !== 'connected') {
        throw new AppError({
          code: 'CONNECTION_NOT_READY',
          statusCode: 400,
          safeMessage: connection
            ? `${adapter.displayName} connection status is "${connection.status}". Reconnect in Integrations.`
            : `${adapter.displayName} is not connected. Connect it in Integrations first.`,
        });
      }

      const scopeCheck = hasRequiredScopes(tool, connection.scopes ?? []);
      if (!scopeCheck.ok) {
        throw new AppError({
          code: 'FORBIDDEN_SCOPE',
          statusCode: 403,
          safeMessage: `${adapter.displayName} connection lacks required scope(s): ${scopeCheck.missingScopes.join(', ')}`,
        });
      }

      // Checked against the same connection row that supplies the credentials below.
      let approvedKey: string | null | undefined;
      if (params.approvedHash !== undefined) {
        const current = await this.workflowApproval(params.userId, tool, validatedArgs, connection);
        if (current.hash !== params.approvedHash) {
          throw new AppError({ code: 'APPROVAL_INVALID', statusCode: 403,
            safeMessage: 'The connected account or saved key changed after approval. No action was executed.' });
        }
        approvedKey = current.savedKey;
      }

      // Approvals and replay records are bound to the arguments and to the connected account.
      const fingerprint = hashArguments({ argsHash, connectionId: connection.id, account: connection.externalAccountId });

      // Workflow consent is explicit, attached to the saved step, and never permits destructive tools.
      const testBypass = this.env.NODE_ENV === 'test' && params.skipApprovalGate === true;
      const workflowAuthorized = params.source === 'workflow' && !!params.workflowRunId &&
        params.workflowWriteAuthorized === true && tool.actionType === 'write';
      if (params.source === 'workflow' && !testBypass &&
          (tool.actionType === 'destructive' || (tool.actionType === 'write' && !workflowAuthorized))) {
        throw new AppError({ code: 'FORBIDDEN', statusCode: 403, safeMessage: 'Workflow write not explicitly authorized or action is destructive.' });
      }
      // 7. Server-enforced human approval gate for consequential actions
      const requireApproval =
        !testBypass && !workflowAuthorized &&
        (policy
          ? policy.requireApproval || (Boolean(endpoint?.requireApprovalForWrites) && tool.actionType !== 'read')
          : tool.requiresApprovalByDefault || (Boolean(endpoint?.requireApprovalForWrites) && tool.actionType !== 'read'));

      if (requireApproval) {
        if (approvalIdRaw) {
          const [existingApproval] = await this.db
            .select()
            .from(actionApprovals)
            .where(
              and(
                eq(actionApprovals.id, approvalIdRaw),
                eq(actionApprovals.userId, params.userId)
              )
            )
            .limit(1);

          if (!existingApproval) {
            throw new AppError({
              code: 'APPROVAL_INVALID',
              statusCode: 403,
              safeMessage: 'Approval record not found for your account.',
            });
          }

          if (existingApproval.mcpTokenId !== (params.mcpTokenId ?? null) ||
              (params.source === 'mcp' && existingApproval.endpointId !== params.endpointId)) {
            throw new AppError({code:'APPROVAL_INVALID',statusCode:403,safeMessage:'Approval belongs to a different credential or endpoint.'});
          }

          if (existingApproval.toolName !== tool.name) {
            throw new AppError({
              code: 'APPROVAL_INVALID',
              statusCode: 403,
              safeMessage: `Approval ${approvalIdRaw} belongs to "${existingApproval.toolName}", not "${tool.name}".`,
            });
          }

          if (existingApproval.argumentsHash !== fingerprint) {
            throw new AppError({
              code: 'APPROVAL_INVALID',
              statusCode: 403,
              safeMessage:
                'Approval arguments mismatch: exact arguments and the same connected account must match the approved action.',
            });
          }

          const now = new Date();
          if (existingApproval.expiresAt <= now) {
            await this.db
              .update(actionApprovals)
              .set({ status: 'expired' })
              .where(and(eq(actionApprovals.id, existingApproval.id), eq(actionApprovals.userId, params.userId), eq(actionApprovals.status, 'approved')));
            throw new AppError({
              code: 'APPROVAL_INVALID',
              statusCode: 403,
              safeMessage: 'Approval has expired. Request a fresh approval.',
            });
          }

          if (existingApproval.status !== 'approved') {
            throw new AppError({
              code: 'APPROVAL_INVALID',
              statusCode: 403,
              safeMessage: `Approval status is "${existingApproval.status}" and cannot be executed.`,
            });
          }

          const updated = await this.db
            .update(actionApprovals)
            .set({ status: 'consumed', consumedAt: now })
            .where(
              and(
                eq(actionApprovals.id, existingApproval.id),
                eq(actionApprovals.userId, params.userId),
                eq(actionApprovals.status, 'approved'),
                gt(actionApprovals.expiresAt, now)
              )
            )
            .returning({ id: actionApprovals.id });

          if (updated.length === 0) {
            throw new AppError({
              code: 'APPROVAL_INVALID',
              statusCode: 403,
              safeMessage: 'Approval was already consumed or expired.',
            });
          }
          consumedApprovalId = existingApproval.id;
        } else {
          const ttlMinutes = Number(this.env.APPROVAL_TTL_MINUTES ?? '10');
          const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
          const summary = tool.summarizeAction(validatedArgs);

          const argumentsPreview = previewForApproval(validatedArgs);

          const [createdApproval] = await this.db.transaction(async (tx) => {
            // Lock the account so parallel requests are counted one at a time.
            await tx.select({ id: users.id }).from(users).where(eq(users.id, params.userId)).for('no key update');
            const now = new Date();
            const dayAgo = new Date(now.getTime() - 24 * 60 * 60_000);
            const waiting = and(eq(actionApprovals.status, 'pending'), gt(actionApprovals.expiresAt, now));
            const today = gt(actionApprovals.createdAt, dayAgo);
            // A request can wait longer than a day, so only the byte total is limited to the last one.
            const [held] = await tx.select({
              pending: sql<number>`count(*) filter (where ${waiting})`.mapWith(Number),
              bytes: sql<number>`coalesce(sum(octet_length(${actionApprovals.argumentsPreview}::text)) filter (where ${today}), 0)`.mapWith(Number),
            }).from(actionApprovals).where(and(eq(actionApprovals.userId, params.userId), or(today, waiting)));
            if ((held?.pending ?? 0) >= MAX_PENDING_APPROVALS) {
              throw new AppError({ code: 'RATE_LIMITED', statusCode: 429,
                safeMessage: `${MAX_PENDING_APPROVALS} requests are already waiting for approval. Decide some of them, or wait for them to expire.` });
            }
            if ((held?.bytes ?? 0) + Buffer.byteLength(JSON.stringify(argumentsPreview)) > MAX_APPROVAL_BYTES_PER_DAY) {
              throw new AppError({ code: 'RATE_LIMITED', statusCode: 429,
                safeMessage: 'This account has reached its daily limit for approval data. Try again tomorrow.' });
            }
            return tx
              .insert(actionApprovals)
              .values({
                userId: params.userId,
                endpointId: endpoint?.id ?? null,
                provider: tool.provider,
                toolName: tool.name,
                riskLevel: tool.actionType,
                argumentsHash: fingerprint,
                argumentsPreview,
                summary,
                status: 'pending',
                requestedBySource: params.source,
                mcpTokenId: params.mcpTokenId ?? null,
                expiresAt,
              })
              .returning({ id: actionApprovals.id, expiresAt: actionApprovals.expiresAt });
          });

          await writeLog({
            status: 'approval_required',
            approvalId: createdApproval?.id,
            errorCode: 'APPROVAL_REQUIRED',
            safeErrorMessage: `Explicit approval required before executing "${tool.name}".`,
          });

          // Someone using Try a tool is already looking at the screen.
          if (params.source !== 'explorer') {
            this.notices.notify(params.userId, { summary, page: 'approvals', requestId: createdApproval!.id });
          }

          const appBaseUrl = (this.env.APP_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
          const approvalUrl = `${appBaseUrl}/approvals?request=${createdApproval!.id}`;
          throw new AppError({
            code: 'APPROVAL_REQUIRED',
            statusCode: 403,
            safeMessage: `Action "${summary}" requires explicit user approval. Approve request ${createdApproval!.id} at ${approvalUrl}, then retry with _approvalId="${createdApproval!.id}".`,
            metadata: {
              approvalId: createdApproval!.id,
              approvalUrl,
              expiresAt: createdApproval!.expiresAt.toISOString(),
              summary,
            },
          });
        }
      }

      // Check permissions and approvals before any replay. Preserve legacy successful
      // rows, but bind new results to the connection as well as the arguments.
      const mutation = tool.actionType !== 'read';
      const keyHash = idempotencyKeyRaw ? hashToken(idempotencyKeyRaw) : undefined;
      const key = { userId: params.userId, toolName: tool.name, keyHash: keyHash ?? '' };
      const keys = idempotencyKeys;
      const target = [keys.userId, keys.toolName, keys.keyHash];
      const now = new Date();
      const replaceable = and(eq(keys.responseStatus, 200), lte(keys.expiresAt, now));
      const ttl = 24 * 60 * 60_000;
      // Refresh before reserving so a failed token refresh cannot strand a write.
      const credentials = isHttp
        ? { accessToken: '', authMethod: 'api_key' as const, scopes: [], metadata: {} }
        : await this.tokenManager.getValidCredentials(this.db, adapter, connection as typeof providerConnections.$inferSelect);
      let claimId: string | undefined;
      if (keyHash) {
        if (mutation) {
          // 102 = in progress or interrupted. Never release it on a timer.
          // A fresh UUID fences late completions when a completed key is reused.
          const claim = {
            ...key, id: randomUUID(), requestHash: fingerprint, responseStatus: 102,
            responsePayload: {}, createdAt: now, expiresAt: new Date(now.getTime() + ttl),
          };
          const [owned] = await this.db.insert(keys).values(claim)
            .onConflictDoUpdate({ target, set: claim, setWhere: replaceable })
            .returning({ id: keys.id });
          claimId = owned?.id;
        }
        if (!claimId) {
          const [cached] = await this.db.select().from(keys).where(and(
            eq(keys.userId, key.userId), eq(keys.toolName, key.toolName), eq(keys.keyHash, keyHash),
          )).limit(1);
          if (mutation && (!cached || cached.responseStatus !== 200)) {
            params.onWriteBoundary?.();
            throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409,
              safeMessage: 'Write already in progress or unresolved. Review provider activity before retrying.' });
          }
          if (cached && (mutation || cached.expiresAt > now)) {
            if (cached.requestHash !== fingerprint && cached.requestHash !== argsHash) {
              throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409,
                safeMessage: 'Idempotency key already used with different arguments or connection.' });
            }
            if (mutation) params.onWriteBoundary?.();
            await writeLog({
              status: 'success',
              approvalId: consumedApprovalId,
              responseSummary: { idempotentReplay: true },
            });

            return {
              ok: true,
              toolName: tool.name,
              provider: tool.provider,
              durationMs: Math.max(0, Date.now() - startedAt),
              data: cached.responsePayload,
              approvalId: consumedApprovalId,
              idempotentReplay: true,
              correlationId,
            };
          }
        }
      }

      if (mutation) {
        dispatchedWrite = true;
        params.onWriteBoundary?.();
      }
      const data = await tool.execute(validatedArgs, {
        userId: params.userId,
        connectionId: connection.id,
        credentials,
        fetchImpl: this.fetchImpl,
        correlationId,
        env: this.env,
        ...(approvedKey === undefined ? {} : { approvedKey }),
      });

      if (keyHash) {
        const storedPayload =
          typeof data === 'object' && data !== null && !Array.isArray(data)
            ? (data as Record<string, unknown>)
            : { result: data };
        const completed = {
          responseStatus: 200, responsePayload: storedPayload, requestHash: fingerprint,
          expiresAt: new Date(Date.now() + ttl),
        };
        if (claimId) {
          const [saved] = await this.db.update(keys).set(completed)
            .where(and(eq(keys.id, claimId), eq(keys.responseStatus, 102))).returning({ id: keys.id });
          if (!saved) throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409,
            safeMessage: 'Could not confirm write receipt. Review provider activity.' });
        } else {
          await this.db.insert(keys).values({ ...key, ...completed })
            .onConflictDoUpdate({ target, set: completed, setWhere: replaceable });
        }
      }

      await writeLog({
        status: 'success',
        approvalId: consumedApprovalId,
        responseSummary: summarizeForLog(data),
      });

      return {
        ok: true,
        toolName: tool.name,
        provider: tool.provider,
        durationMs: Math.max(0, Date.now() - startedAt),
        data,
        approvalId: consumedApprovalId,
        correlationId,
      };
    } catch (err) {
      if (err instanceof AppError && err.code === 'APPROVAL_REQUIRED') {
        throw err;
      }
      const appErr =
        err instanceof AppError
          ? err
          : new AppError({
              code: 'INTERNAL_ERROR',
              statusCode: 500,
              safeMessage: 'Tool execution failed unexpectedly.',
              internalDetails: err instanceof Error ? err.message : String(err),
            });

      const status: ExecutionLogStatus =
        appErr.code === 'RATE_LIMITED' ? 'rate_limited' :
        appErr.code === 'FORBIDDEN' ||
        appErr.code === 'FORBIDDEN_SCOPE' ||
        appErr.code === 'APPROVAL_INVALID'
          ? 'denied'
          : 'failed';

      await writeLog({
        status,
        approvalId: consumedApprovalId,
        errorCode: appErr.code,
        safeErrorMessage: toSafeErrorPayload(appErr).body.error.message,
        internalErrorDetails: appErr.internalDetails ?? appErr.message,
      }).catch(() => undefined);

      if (dispatchedWrite && (appErr.retryable || appErr.statusCode >= 500)) {
        throw new AppError({
          code: appErr.code, statusCode: appErr.statusCode,
          safeMessage: 'Write outcome uncertain. Check provider activity before submitting another write.',
          metadata: { needsReview: true, correlationId },
        });
      }
      throw appErr;
    }
  }
}
