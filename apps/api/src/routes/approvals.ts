import { and, desc, eq, gt, inArray, lte, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  actionApprovals,
  executionLogs,
  mcpAccessTokens,
  providerConnections,
  workflowRuns,
  workflowStepRuns,
  workflows,
} from '@actionbridge/db';
import { registryFor } from '@actionbridge/mcp-server/custom-servers';
import { AppError, redactSecrets } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';

const statuses = ['pending', 'approved', 'consumed', 'denied', 'expired'] as const;
type ActionApprovalRow = typeof actionApprovals.$inferSelect;

export interface SafeResourceLink {
  label: string;
  url: string;
}

export interface ApprovalReceiptPayload {
  executionLogId: string;
  status: string;
  executedAt: string;
  durationMs: number;
  correlationId: string;
  errorCode: string | null;
  safeErrorMessage: string | null;
  outputPreview: Record<string, unknown> | null;
  resourceLinks: SafeResourceLink[];
}

export interface ApprovalTimelineEvent {
  stage: 'requested' | 'decided' | 'executed' | 'expired';
  label: string;
  at: string;
  detail: string;
}

const DESTINATION_KEYS = [
  'recipient',
  'to',
  'email',
  'channelName',
  'channelId',
  'channel',
  'chatId',
  'calendarId',
  'spreadsheetId',
  'documentId',
  'databaseId',
  'pageId',
  'parentId',
  'folderId',
  'fileId',
  'videoId',
  'playlistId',
  'projectId',
  'projectKey',
  'siteId',
  'deploymentId',
  'teamId',
  'taskId',
  'boardId',
  'listId',
  'cardId',
  'issueKey',
  'issueId',
  'issueNumber',
  'pullNumber',
  'eventId',
  'projectRef',
  'serviceId',
  'deployId',
  'spaceId',
  'formId',
  'meetingId',
  'fileKey',
  'workspaceGid',
  'projectGid',
  'taskGid',
  'path',
  'userId',
  'url',
] as const;

const LINK_KEY_LABELS: Record<string, string> = {
  htmlUrl: 'Open in app',
  html_url: 'Open in app',
  webViewLink: 'Open file',
  permalink: 'Open thread',
  issueUrl: 'Open issue',
  eventLink: 'Open calendar event',
  spreadsheetUrl: 'Open spreadsheet',
  videoUrl: 'Open video',
  webUrl: 'Open in browser',
  link: 'Open resource',
  url: 'Open resource',
};

const SOURCE_LABELS: Record<string, string> = {
  mcp: 'MCP client',
  explorer: 'Try a tool',
  workflow: 'Automation',
};

function asSafeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.startsWith('https://')) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.hostname ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function extractSafeResourceLinks(
  summary: Record<string, unknown> | null | undefined
): SafeResourceLink[] {
  if (!summary || typeof summary !== 'object') return [];
  const links: SafeResourceLink[] = [];
  const seen = new Set<string>();

  const walk = (node: unknown, depth: number) => {
    if (depth > 3 || links.length >= 5 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const record = node as Record<string, unknown>;
    for (const [key, val] of Object.entries(record)) {
      if (links.length >= 5) break;
      if (typeof val === 'string' && (key in LINK_KEY_LABELS || /url|link/i.test(key))) {
        const safe = asSafeHttpsUrl(val);
        if (safe && !seen.has(safe)) {
          seen.add(safe);
          links.push({ label: LINK_KEY_LABELS[key] ?? 'Open resource', url: safe });
        }
      } else if (val && typeof val === 'object') {
        walk(val, depth + 1);
      }
    }
  };

  walk(summary, 0);
  return links;
}

function classifyIrreversibility(toolName: string, riskLevel: string): {
  irreversible: boolean;
  warning: string | null;
} {
  if (riskLevel === 'destructive' || /(_delete_|_remove_|_destroy_|_purge_)/i.test(toolName)) {
    return {
      irreversible: true,
      warning:
        'Irreversible destructive action: deleted or permanently removed data in the external app cannot be undone by ActionBridge.',
    };
  }
  if (/(_send_|_post_comment|_add_issue_comment|_reply|_publish_)/i.test(toolName)) {
    return {
      irreversible: true,
      warning: 'External message or publication cannot be recalled once delivered.',
    };
  }
  return { irreversible: false, warning: null };
}

function extractDestination(
  argsPreview: Record<string, unknown> | null | undefined,
  fallbackAccount: string | null,
  providerDisplayName: string
): string {
  const args = argsPreview ?? {};
  const owner = typeof args.owner === 'string' ? args.owner.trim() : '';
  const repo = typeof args.repo === 'string' ? args.repo.trim() : '';
  if (owner && repo) return `${owner}/${repo}`;
  if (typeof args.repository === 'string' && args.repository.trim()) return args.repository.trim();

  for (const key of DESTINATION_KEYS) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim().slice(0, 160);
    }
    if (Array.isArray(val) && val.length > 0) {
      const joined = val.filter((v): v is string => typeof v === 'string' && Boolean(v.trim())).join(', ');
      if (joined) return joined.slice(0, 160);
    }
  }

  return fallbackAccount ? `${providerDisplayName} (${fallbackAccount})` : providerDisplayName;
}

function deriveExecutionStatus(
  row: ActionApprovalRow,
  receiptLog: { status: string } | undefined
): string {
  if (row.status === 'pending') return 'awaiting_review';
  if (row.status === 'approved') return 'approved_awaiting_client_retry';
  if (row.status === 'denied') return 'rejected_or_revoked';
  if (row.status === 'expired') return 'expired';
  if (row.status === 'consumed') {
    if (!receiptLog) return 'consumed';
    return receiptLog.status === 'success' ? 'executed_succeeded' : 'executed_failed';
  }
  return row.status;
}

function buildApprovalTimeline(
  row: ActionApprovalRow,
  receiptLog:
    | {
        status: string;
        durationMs: number;
        safeErrorMessage: string | null;
        createdAt: Date;
      }
    | undefined
): ApprovalTimelineEvent[] {
  const events: ApprovalTimelineEvent[] = [
    {
      stage: 'requested',
      label: 'Requested',
      at: row.createdAt.toISOString(),
      detail: `Requested via ${SOURCE_LABELS[row.requestedBySource] ?? row.requestedBySource}`,
    },
  ];

  if (row.decidedAt) {
    events.push({
      stage: 'decided',
      label: row.status === 'denied' ? 'Rejected / Revoked' : 'Approved once',
      at: row.decidedAt.toISOString(),
      detail:
        row.status === 'denied'
          ? 'Authorization rejected or unused approval revoked.'
          : 'Single-use authorization granted for the exact approved arguments.',
    });
  }

  if (row.consumedAt || receiptLog) {
    const executedAt = (receiptLog?.createdAt ?? row.consumedAt)!;
    events.push({
      stage: 'executed',
      label:
        receiptLog?.status === 'success'
          ? 'Executed'
          : receiptLog
            ? 'Execution failed'
            : 'Consumed',
      at: executedAt.toISOString(),
      detail: receiptLog
        ? receiptLog.status === 'success'
          ? `Completed in ${receiptLog.durationMs} ms`
          : receiptLog.safeErrorMessage ?? 'Execution failed after approval'
        : 'Single-use approval consumed on client retry.',
    });
  } else if (row.status === 'expired') {
    events.push({
      stage: 'expired',
      label: 'Expired',
      at: row.expiresAt.toISOString(),
      detail: 'Approval window elapsed before completion.',
    });
  }

  return events;
}

async function enrichActionApprovals(
  ctx: ApiContext,
  userId: string,
  rows: ActionApprovalRow[]
) {
  if (!rows.length) return [];

  const rowIds = rows.map((r) => r.id);
  const tokenIds = [...new Set(rows.map((r) => r.mcpTokenId).filter((id): id is string => Boolean(id)))];
  const providers = [...new Set(rows.map((r) => r.provider))];

  const [tokens, conns, logs, registry] = await Promise.all([
    tokenIds.length > 0
      ? ctx.db
          .select({
            id: mcpAccessTokens.id,
            name: mcpAccessTokens.name,
            tokenPrefix: mcpAccessTokens.tokenPrefix,
          })
          .from(mcpAccessTokens)
          .where(and(eq(mcpAccessTokens.userId, userId), inArray(mcpAccessTokens.id, tokenIds)))
      : Promise.resolve([]),
    ctx.db
      .select({
        provider: providerConnections.provider,
        externalAccountName: providerConnections.externalAccountName,
        externalAccountEmail: providerConnections.externalAccountEmail,
        status: providerConnections.status,
      })
      .from(providerConnections)
      .where(and(eq(providerConnections.userId, userId), inArray(providerConnections.provider, providers))),
    ctx.db
      .select({
        id: executionLogs.id,
        approvalId: executionLogs.approvalId,
        status: executionLogs.status,
        durationMs: executionLogs.durationMs,
        responseSummary: executionLogs.responseSummary,
        errorCode: executionLogs.errorCode,
        safeErrorMessage: executionLogs.safeErrorMessage,
        correlationId: executionLogs.correlationId,
        createdAt: executionLogs.createdAt,
      })
      .from(executionLogs)
      .where(
        and(
          eq(executionLogs.userId, userId),
          inArray(executionLogs.approvalId, rowIds),
          ne(executionLogs.status, 'approval_required')
        )
      )
      .orderBy(desc(executionLogs.createdAt)),
    registryFor(ctx.db, ctx.registry, userId),
  ]);

  const tokenMap = new Map(tokens.map((t) => [t.id, t]));
  const connMap = new Map(conns.map((c) => [c.provider, c]));
  const logByApproval = new Map<string, (typeof logs)[number]>();
  for (const log of logs) {
    if (log.approvalId && !logByApproval.has(log.approvalId)) {
      logByApproval.set(log.approvalId, log);
    }
  }

  return rows.map((row) => {
    const token = row.mcpTokenId ? tokenMap.get(row.mcpTokenId) : undefined;
    const conn = connMap.get(row.provider);
    const adapter = registry.getProvider(row.provider);
    const tool = registry.getTool(row.toolName);
    const receiptLog = logByApproval.get(row.id);

    const providerDisplayName = adapter?.displayName ?? row.provider;
    const operationTitle = tool?.title ?? row.toolName;
    const irreversibility = classifyIrreversibility(row.toolName, row.riskLevel);
    const destination = extractDestination(
      row.argumentsPreview,
      conn?.externalAccountName ?? null,
      providerDisplayName
    );
    const requestedPermissions = tool?.requiredScopes.length ? [...tool.requiredScopes] : [row.riskLevel];
    const executionStatus = deriveExecutionStatus(row, receiptLog);

    const expectedConsequences = irreversibility.irreversible
      ? row.riskLevel === 'destructive'
        ? `Executes ${operationTitle} against ${destination}. Permanent changes cannot be undone.`
        : `Sends or publishes ${operationTitle} to ${destination} once authorized and retried by the client.`
      : `Executes ${operationTitle} on ${destination} once when the client retries with this single-use approval.`;

    const receipt: ApprovalReceiptPayload | null = receiptLog
      ? {
          executionLogId: receiptLog.id,
          status: receiptLog.status,
          executedAt: receiptLog.createdAt.toISOString(),
          durationMs: receiptLog.durationMs,
          correlationId: receiptLog.correlationId,
          errorCode: receiptLog.errorCode,
          safeErrorMessage: receiptLog.safeErrorMessage,
          outputPreview: receiptLog.responseSummary ? redactSecrets(receiptLog.responseSummary) : null,
          resourceLinks: extractSafeResourceLinks(receiptLog.responseSummary),
        }
      : null;

    return {
      ...row,
      directPath: `/approvals?request=${row.id}`,
      client: {
        id: row.mcpTokenId,
        name:
          token?.name ??
          (row.requestedBySource === 'explorer'
            ? 'Workspace Try a tool'
            : row.requestedBySource === 'workflow'
              ? 'Automation runner'
              : 'MCP client'),
        source: row.requestedBySource,
        tokenPrefix: token?.tokenPrefix ?? null,
      },
      account: {
        provider: row.provider,
        displayName: providerDisplayName,
        externalAccountName: conn?.externalAccountName ?? null,
        externalAccountEmail: conn?.externalAccountEmail ?? null,
        connectionStatus: conn?.status ?? 'unknown',
      },
      operation: {
        toolName: row.toolName,
        title: operationTitle,
        description: tool?.description ?? row.summary,
        riskLevel: row.riskLevel,
        irreversible: irreversibility.irreversible,
        irreversibilityWarning: irreversibility.warning,
      },
      destination,
      requestedPermissions,
      expectedConsequences,
      executionStatus,
      receipt,
      timeline: buildApprovalTimeline(row, receiptLog),
    };
  });
}

export async function registerApprovalRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);

  app.get('/api/approvals', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const cursor = z.union([z.string().uuid(), z.literal('done')]).optional();
    const query = z
      .object({
        q: z.string().trim().max(160).optional(),
        actionCursor: cursor,
        workflowCursor: cursor,
        status: z.enum([...statuses, 'all', 'history']).default('all'),
      })
      .safeParse(request.query);
    if (!query.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Invalid approval filter or cursor.',
      });
    }

    const owner = eq(actionApprovals.userId, auth.user.id);
    const { q, actionCursor, workflowCursor } = query.data;
    const history = query.data.status === 'history';
    const actionStatusFilter =
      query.data.status === 'all' || query.data.status === 'history' ? null : query.data.status;

    if (!history) {
      await ctx.db
        .update(actionApprovals)
        .set({ status: 'expired' })
        .where(
          and(
            owner,
            inArray(actionApprovals.status, ['pending', 'approved']),
            lte(actionApprovals.expiresAt, new Date())
          )
        );
    }

    const [rows, workflowApprovals] = await Promise.all([
      actionCursor === 'done'
        ? Promise.resolve([])
        : ctx.db
            .select()
            .from(actionApprovals)
            .where(
              and(
                owner,
                q
                  ? sql`position(lower(${q}) in lower(concat_ws(' ', ${actionApprovals.toolName}, ${actionApprovals.provider}, ${actionApprovals.summary}, ${actionApprovals.id}))) > 0`
                  : undefined,
                actionCursor
                  ? history
                    ? sql`(coalesce(${actionApprovals.consumedAt}, ${actionApprovals.decidedAt}, ${actionApprovals.createdAt}), ${actionApprovals.id}) < (select coalesce(consumed_at, decided_at, created_at), id from action_approvals where id=${actionCursor} and user_id=${auth.user.id})`
                    : sql`(${actionApprovals.createdAt}, ${actionApprovals.id}) < (select created_at, id from action_approvals where id=${actionCursor} and user_id=${auth.user.id})`
                  : undefined,
                history
                  ? inArray(actionApprovals.status, ['approved', 'consumed', 'denied', 'expired'])
                  : actionStatusFilter
                    ? eq(actionApprovals.status, actionStatusFilter)
                    : undefined
              )
            )
            .orderBy(
              history
                ? desc(sql`coalesce(${actionApprovals.consumedAt}, ${actionApprovals.decidedAt}, ${actionApprovals.createdAt})`)
                : desc(actionApprovals.createdAt),
              desc(actionApprovals.id)
            )
            .limit(101),
      workflowCursor !== 'done' && (history || query.data.status === 'pending' || query.data.status === 'all')
        ? ctx.db
            .select({
              id: workflowStepRuns.id,
              runId: workflowRuns.id,
              workflowId: workflows.id,
              workflowName: workflows.name,
              decidedAt: workflowStepRuns.approvalDecidedAt,
              stepStatus: workflowStepRuns.status,
              stepId: workflowStepRuns.stepId,
              summary: workflowStepRuns.approvalSummary,
              argumentsPreview: workflowStepRuns.inputSnapshot,
              expiresAt: workflowStepRuns.approvalExpiresAt,
            })
            .from(workflowStepRuns)
            .innerJoin(workflowRuns, eq(workflowStepRuns.workflowRunId, workflowRuns.id))
            .innerJoin(
              workflows,
              and(eq(workflowRuns.workflowId, workflows.id), eq(workflowRuns.userId, workflows.userId))
            )
            .where(
              and(
                eq(workflowRuns.userId, auth.user.id),
                history
                  ? sql`${workflowStepRuns.approvalDecidedAt} is not null`
                  : eq(workflowRuns.status, 'awaiting_approval'),
                q
                  ? sql`position(lower(${q}) in lower(concat_ws(' ', ${workflows.name}, ${workflowStepRuns.stepId}, ${workflowRuns.id}, ${workflowStepRuns.approvalSummary}))) > 0`
                  : undefined,
                workflowCursor && history
                  ? sql`(${workflowStepRuns.approvalDecidedAt}, ${workflowStepRuns.id}) < (select s.approval_decided_at, s.id from workflow_step_runs s join workflow_runs r on r.id=s.workflow_run_id where s.id=${workflowCursor} and r.user_id=${auth.user.id})`
                  : workflowCursor
                    ? sql`(${workflowStepRuns.approvalExpiresAt}, ${workflowStepRuns.id}) > (select s.approval_expires_at, s.id from workflow_step_runs s join workflow_runs r on r.id=s.workflow_run_id where s.id=${workflowCursor} and r.user_id=${auth.user.id})`
                    : undefined,
                history
                  ? undefined
                  : and(eq(workflowStepRuns.status, 'awaiting_approval'), gt(workflowStepRuns.approvalExpiresAt, new Date()))
              )
            )
            .orderBy(
              history ? desc(workflowStepRuns.approvalDecidedAt) : workflowStepRuns.approvalExpiresAt,
              history ? desc(workflowStepRuns.id) : workflowStepRuns.id
            )
            .limit(101)
        : Promise.resolve([]),
    ]);

    const enrichedApprovals = await enrichActionApprovals(ctx, auth.user.id, rows.slice(0, 100));

    return reply.header('Cache-Control', 'private, no-store').send({
      approvals: enrichedApprovals,
      workflowApprovals: workflowApprovals.slice(0, 100),
      next:
        rows.length > 100 || workflowApprovals.length > 100
          ? {
              actionCursor: rows.length > 100 ? rows[99]!.id : 'done',
              workflowCursor: workflowApprovals.length > 100 ? workflowApprovals[99]!.id : 'done',
            }
          : null,
    });
  });

  app.get('/api/approvals/live', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const nowIso = new Date().toISOString();
    const [actionStats, workflowStats] = await Promise.all([
      ctx.db
        .select({
          pendingActions: sql<number>`count(*) filter (where ${actionApprovals.status} = 'pending' and ${actionApprovals.expiresAt} > ${nowIso}::timestamptz)`.mapWith(Number),
          approvedActions: sql<number>`count(*) filter (where ${actionApprovals.status} = 'approved' and ${actionApprovals.expiresAt} > ${nowIso}::timestamptz)`.mapWith(Number),
          latestActionAt: sql<string | null>`max(${actionApprovals.createdAt})`,
          latestDecisionAt: sql<string | null>`max(coalesce(${actionApprovals.consumedAt}, ${actionApprovals.decidedAt}))`,
        })
        .from(actionApprovals)
        .where(eq(actionApprovals.userId, auth.user.id)),
      ctx.db
        .select({
          pendingWorkflows: sql<number>`count(*) filter (where ${workflowRuns.status} = 'awaiting_approval' and ${workflowStepRuns.status} = 'awaiting_approval' and ${workflowStepRuns.approvalExpiresAt} > ${nowIso}::timestamptz)`.mapWith(Number),
          latestWorkflowAt: sql<string | null>`max(coalesce(${workflowStepRuns.approvalDecidedAt}, ${workflowStepRuns.startedAt}))`,
        })
        .from(workflowStepRuns)
        .innerJoin(workflowRuns, eq(workflowStepRuns.workflowRunId, workflowRuns.id))
        .where(eq(workflowRuns.userId, auth.user.id)),
    ]);

    const a = actionStats[0];
    const w = workflowStats[0];
    const pendingActions = a?.pendingActions ?? 0;
    const approvedActions = a?.approvedActions ?? 0;
    const pendingWorkflows = w?.pendingWorkflows ?? 0;
    const latestActionAt = a?.latestActionAt ?? null;
    const latestWorkflowAt = w?.latestWorkflowAt ?? null;
    const latestDecisionAt = a?.latestDecisionAt ?? null;
    const digest = [
      pendingActions,
      approvedActions,
      pendingWorkflows,
      latestActionAt ?? '',
      latestDecisionAt ?? '',
      latestWorkflowAt ?? '',
    ].join(':');

    return reply.header('Cache-Control', 'private, no-store').send({
      pendingActions,
      approvedActions,
      pendingWorkflows,
      latestActionAt,
      latestWorkflowAt,
      digest,
    });
  });

  app.get('/api/approvals/:id', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const params = z.object({ id: z.string().uuid() }).safeParse(request.params);
    if (!params.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Invalid approval identifier.',
      });
    }

    const { id } = params.data;
    const now = new Date();
    const [actionRow] = await ctx.db
      .select()
      .from(actionApprovals)
      .where(and(eq(actionApprovals.id, id), eq(actionApprovals.userId, auth.user.id)))
      .limit(1);

    if (actionRow) {
      let currentRow = actionRow;
      if (
        (actionRow.status === 'pending' || actionRow.status === 'approved') &&
        actionRow.expiresAt <= now
      ) {
        const [expiredRow] = await ctx.db
          .update(actionApprovals)
          .set({ status: 'expired' })
          .where(
            and(
              eq(actionApprovals.id, id),
              eq(actionApprovals.userId, auth.user.id),
              inArray(actionApprovals.status, ['pending', 'approved'])
            )
          )
          .returning();
        if (expiredRow) currentRow = expiredRow;
      }

      const [enriched] = await enrichActionApprovals(ctx, auth.user.id, [currentRow]);
      return reply.header('Cache-Control', 'private, no-store').send({
        kind: 'action',
        approval: enriched,
      });
    }

    const [workflowRow] = await ctx.db
      .select({
        id: workflowStepRuns.id,
        runId: workflowRuns.id,
        workflowId: workflows.id,
        workflowName: workflows.name,
        runStatus: workflowRuns.status,
        decidedAt: workflowStepRuns.approvalDecidedAt,
        stepStatus: workflowStepRuns.status,
        stepId: workflowStepRuns.stepId,
        summary: workflowStepRuns.approvalSummary,
        argumentsPreview: workflowStepRuns.inputSnapshot,
        expiresAt: workflowStepRuns.approvalExpiresAt,
      })
      .from(workflowStepRuns)
      .innerJoin(workflowRuns, eq(workflowStepRuns.workflowRunId, workflowRuns.id))
      .innerJoin(
        workflows,
        and(eq(workflowRuns.workflowId, workflows.id), eq(workflowRuns.userId, workflows.userId))
      )
      .where(and(eq(workflowStepRuns.id, id), eq(workflowRuns.userId, auth.user.id)))
      .limit(1);

    if (workflowRow) {
      return reply.header('Cache-Control', 'private, no-store').send({
        kind: 'workflow',
        workflowApproval: workflowRow,
      });
    }

    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      safeMessage: 'Approval request not found.',
    });
  });

  for (const decision of ['approve', 'deny'] as const) {
    app.post('/api/approvals/:id/' + decision, async (request, reply) => {
      const auth = await requireSession(request, ctx.db);
      verifyCsrfRequest(request, auth.session, allowedOrigins);
      const params = z.object({ id: z.uuid() }).safeParse(request.params);
      if (!params.success) {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          safeMessage: 'Invalid approval identifier.',
        });
      }
      const owner = and(eq(actionApprovals.id, params.data.id), eq(actionApprovals.userId, auth.user.id));
      const now = new Date();
      // Conditional transition is atomic with consumption and concurrent decisions.
      const [updated] = await ctx.db
        .update(actionApprovals)
        .set({
          status: decision === 'approve' ? 'approved' : 'denied',
          decidedAt: now,
        })
        .where(
          and(
            owner,
            decision === 'approve'
              ? eq(actionApprovals.status, 'pending')
              : inArray(actionApprovals.status, ['pending', 'approved']),
            gt(actionApprovals.expiresAt, now)
          )
        )
        .returning();
      if (updated) {
        const [enriched] = await enrichActionApprovals(ctx, auth.user.id, [updated]);
        return reply.send({ approval: enriched ?? updated });
      }
      await ctx.db
        .update(actionApprovals)
        .set({ status: 'expired' })
        .where(
          and(owner, inArray(actionApprovals.status, ['pending', 'approved']), lte(actionApprovals.expiresAt, now))
        );
      const [row] = await ctx.db
        .select({ status: actionApprovals.status })
        .from(actionApprovals)
        .where(owner)
        .limit(1);
      if (!row) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          safeMessage: 'Approval request not found.',
        });
      }
      throw new AppError({
        code: 'APPROVAL_INVALID',
        statusCode: 400,
        safeMessage: 'Cannot ' + decision + ' request in status "' + row.status + '".',
      });
    });
  }
}
