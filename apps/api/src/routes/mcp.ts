import { createHmac } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  executionLogs,
  mcpAccessTokens,
  mcpEndpoints,
  providerConnections,
  toolPolicies,
} from '@actionbridge/db';
import {
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  exchangeMcpAuthorizationCode,
  issueMcpAuthorizationCode,
  validateRegisteredMcpClient,
  mintPersonalMcpToken,
  normalizeResourceUri,
  registerDynamicOAuthClient,
  verifyMcpBearerToken,
} from '@actionbridge/mcp-server/oauth-provider';
import { markToolReviewed, registryFor } from '@actionbridge/mcp-server/custom-servers';
import { hasRequiredScopes, toolAccess } from '@actionbridge/providers';
import { AppError, constantTimeEqualStrings, CUSTOM_PROVIDER_PATTERN, hashToken, PROVIDER_IDS, redactSecrets, type CustomProviderId } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, SESSION_COOKIE_NAME, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';
import {
  listPermissionProfiles,
  PERMISSION_PROFILE_IDS,
  resolvePermissionProfile,
  simulateToolPermission,
} from '../permission-profiles.js';

function resolveRequestOrigin(request: FastifyRequest, ctx: ApiContext): string {
  const fallback = new URL(ctx.getApiBaseUrl()).origin;
  const allowed = new Set([fallback,new URL(ctx.getAppBaseUrl()).origin]);
  const protoHeader = request.headers['x-forwarded-proto'];
  const proto = typeof protoHeader === 'string' ? protoHeader.split(',')[0]!.trim() : new URL(fallback).protocol.slice(0,-1);
  const candidate = proto + '://' + request.headers.host;
  return allowed.has(candidate) ? candidate : fallback;
}

function validateResource(raw: string, ctx: ApiContext): string {
  let url: URL;
  try { url = new URL(raw); } catch {
    throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid MCP resource.'});
  }
  const allowed = [new URL(ctx.getApiBaseUrl()).origin,new URL(ctx.getAppBaseUrl()).origin];
  if (!allowed.includes(url.origin) || url.username || url.password || raw.includes('?') || raw.includes('#') ||
      !/^\/mcp(?:\/[A-Za-z0-9_-]+)?\/?$/.test(url.pathname)) {
    throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Resource must identify an ActionBridge MCP endpoint.'});
  }
  return normalizeResourceUri(raw);
}

const providerId = z.union([z.enum(PROVIDER_IDS), z.custom<CustomProviderId>((value) => typeof value === 'string' && CUSTOM_PROVIDER_PATTERN.test(value))]);
const agentToolList = z.array(z.string().min(1).max(128)).max(400).nullable();
const agentCallLimit = z.number().int().min(1).max(300).nullable();
const createTokenSchema = z.object({
  endpointId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(['mcp:read', 'mcp:write', 'mcp:tools'])).default(['mcp:tools']),
  allowedProviders: z.array(providerId).max(60).default([]),
  allowedTools: agentToolList.default(null),
  maxCallsPerMinute: agentCallLimit.default(null),
  expiresInDays: z.number().int().min(1).max(365).default(90),
});

const patchAgentProfileSchema = z.object({
  allowedTools: agentToolList,
  maxCallsPerMinute: agentCallLimit,
}).strict();

const patchEndpointSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  allowedProviders: z.array(providerId).max(60).optional(),
  requireApprovalForWrites: z.boolean().optional(),
});

const patchToolPolicySchema = z.object({
  endpointId: z.string().uuid().optional(),
  enabled: z.boolean().optional(),
  requireApproval: z.boolean().optional(),
  maxCallsPerMinute: z.number().int().min(1).max(300).optional(),
});

const simulatePermissionsSchema = z.object({
  endpointId: z.string().uuid().optional(),
  tokenId: z.string().uuid().optional(),
  profileId: z.enum(PERMISSION_PROFILE_IDS).optional(),
  customConfig: z.object({
    scopes: z.array(z.enum(['mcp:read', 'mcp:write', 'mcp:tools'])).min(1).max(3),
    allowedProviders: z.array(providerId).max(60),
    allowedTools: agentToolList,
    maxCallsPerMinute: agentCallLimit,
  }).strict().optional(),
  toolNames: z.array(z.string().min(1).max(128)).max(400).optional(),
  provider: z.string().min(1).max(64).optional(),
  actionType: z.enum(['read', 'write', 'destructive']).optional(),
  includeConnectionChecks: z.boolean().default(true),
}).strict();

const oauthApproveSchema = z.object({
  client_id: z.string().min(1).max(256),
  redirect_uri: z.string().max(2048).url(),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal('S256'),
  resource: z.string().max(2048).url().optional(),
  scope: z.string().max(256).default('mcp:tools'),
  state: z.string().max(2048).optional(),
  endpointId: z.string().uuid().optional(),
  consentProof: z.string().max(128).optional(),
});

const CONSENT_TTL_MS = 5 * 60 * 1000;
const EXPIRING_TOKEN_WINDOW_MS = 72 * 3600_000;
const DIAGNOSTIC_RECENT_ERROR_WINDOW_MS = 24 * 3600_000;

interface DiagnosticCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  remediation?: string;
  actionHref?: string;
  actionLabel?: string;
}

const testReadSchema = z.object({
  toolName: z.string().min(1).max(128),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

function isZeroArgReadTool(tool: {
  actionType: string;
  inputJsonSchema?: Record<string, unknown>;
  inputSchema: z.ZodType;
}): boolean {
  if (tool.actionType !== 'read') return false;
  if (tool.inputJsonSchema) {
    const req = tool.inputJsonSchema.required;
    return !Array.isArray(req) || req.length === 0;
  }
  return tool.inputSchema.safeParse({}).success;
}

function buildDiagnosticChecks(input: {
  endpointEnabled: boolean;
  databaseOk: boolean;
  connectedProvidersCount: number;
  activeTokensCount: number;
  expiredTokensCount: number;
  targetTokensCount: number;
  targetConnectedCount: number;
  discoverableToolsCount: number;
  expiringSoonTokens: Array<{ id: string; name: string }>;
  lastMcpReadTool: string | null;
  lastMcpSuccessTool: string | null;
}): DiagnosticCheck[] {
  const checks: DiagnosticCheck[] = [];
  checks.push({
    id: 'endpoint_enabled',
    label: 'MCP endpoint enabled',
    status: input.endpointEnabled ? 'pass' : 'fail',
    detail: input.endpointEnabled
      ? 'Your MCP endpoint is enabled and accepting authenticated requests.'
      : 'Your MCP endpoint is disabled.',
    ...(!input.endpointEnabled ? { remediation: 'Turn on "Endpoint enabled" under Rules below.' } : {}),
  });
  checks.push({
    id: 'database_health',
    label: 'Workspace storage',
    status: input.databaseOk ? 'pass' : 'fail',
    detail: input.databaseOk ? 'Database connection is healthy.' : 'Database health check failed.',
    ...(!input.databaseOk ? { remediation: 'Retry in a moment or inspect System health on Home.' } : {}),
  });
  checks.push({
    id: 'apps_connected',
    label: 'Connected apps',
    status: input.connectedProvidersCount > 0 ? 'pass' : 'warn',
    detail:
      input.connectedProvidersCount > 0
        ? `${input.connectedProvidersCount} connected app${input.connectedProvidersCount === 1 ? '' : 's'} ready.`
        : 'No apps are connected yet.',
    ...(input.connectedProvidersCount === 0
      ? {
          remediation: 'Connect at least one app before testing tools.',
          actionHref: '/integrations',
          actionLabel: 'Connect an app',
        }
      : {}),
  });
  checks.push({
    id: 'token_issued',
    label: 'Active client token',
    status: input.activeTokensCount > 0 ? 'pass' : input.expiredTokensCount > 0 ? 'fail' : 'warn',
    detail:
      input.activeTokensCount > 0
        ? `${input.activeTokensCount} active client token${input.activeTokensCount === 1 ? '' : 's'}.`
        : input.expiredTokensCount > 0
          ? `${input.expiredTokensCount} client token${input.expiredTokensCount === 1 ? ' has' : 's have'} expired and no active token remains.`
          : 'No active MCP access token exists.',
    ...(input.activeTokensCount === 0
      ? {
          remediation:
            input.expiredTokensCount > 0
              ? 'Your previous client token expired. Create a new token and update your client config.'
              : 'Create a token above or authorize an OAuth client.',
        }
      : {}),
  });
  checks.push({
    id: 'client_connected',
    label: 'Authenticated client activity',
    status: input.targetConnectedCount > 0 ? 'pass' : 'warn',
    detail:
      input.targetConnectedCount > 0
        ? `Authenticated MCP activity detected for ${input.targetConnectedCount} client credential${input.targetConnectedCount === 1 ? '' : 's'}.`
        : input.targetTokensCount > 0
          ? 'Active token exists, but no AI client has authenticated with it yet.'
          : 'Waiting for a token and first client authentication.',
    ...(input.targetConnectedCount === 0
      ? {
          remediation:
            input.targetTokensCount > 0
              ? 'Paste the generated config into your AI client, restart or reload the client, and ask it to list tools — or run the OS test command.'
              : 'Generate a client token, paste the configuration into your AI client, and verify the connection.',
        }
      : {}),
  });
  checks.push({
    id: 'tools_discoverable',
    label: 'Discoverable MCP actions',
    status: input.discoverableToolsCount > 0 ? 'pass' : 'warn',
    detail:
      input.discoverableToolsCount > 0
        ? `${input.discoverableToolsCount} action${input.discoverableToolsCount === 1 ? '' : 's'} currently discoverable via MCP.`
        : input.connectedProvidersCount > 0
          ? 'Apps are connected, but 0 actions are enabled or authorized for this client.'
          : 'No actions discoverable until an app is connected and enabled.',
    ...(input.discoverableToolsCount === 0
      ? {
          remediation:
            input.connectedProvidersCount > 0
              ? 'Check token scopes, selected providers/tools, or per-action toggles under Rules below.'
              : 'Connect an app and enable at least one read action under Rules below.',
        }
      : {}),
  });
  checks.push({
    id: 'token_expiry',
    label: 'Token expiration window',
    status: input.expiringSoonTokens.length > 0 ? 'warn' : 'pass',
    detail:
      input.expiringSoonTokens.length > 0
        ? `${input.expiringSoonTokens.length} active token${input.expiringSoonTokens.length === 1 ? '' : 's'} expiring within 72 hours (${input.expiringSoonTokens.map((t) => t.name).join(', ')}).`
        : 'No active tokens are nearing expiration.',
    ...(input.expiringSoonTokens.length > 0
      ? { remediation: 'Rotate expiring tokens and update your client config before access stops.' }
      : {}),
  });
  checks.push({
    id: 'test_call_verified',
    label: 'Harmless test call',
    status: input.lastMcpReadTool || input.lastMcpSuccessTool ? 'pass' : 'warn',
    detail: input.lastMcpReadTool
      ? `Recent successful MCP read verified (${input.lastMcpReadTool}).`
      : input.lastMcpSuccessTool
        ? `Recent successful MCP call verified (${input.lastMcpSuccessTool}).`
        : 'No successful MCP tool call recorded yet.',
    ...(!(input.lastMcpReadTool || input.lastMcpSuccessTool)
      ? { remediation: 'Ask your connected AI client to run a harmless read (such as listing repositories or channels).' }
      : {}),
  });
  return checks;
}

export async function registerMcpRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);
  async function validateAgentTools(userId: string, names: string[] | null): Promise<string[] | null> {
    if (names === null) return null;
    const registry = await registryFor(ctx.db, ctx.registry, userId);
    if (names.some(name => !registry.getTool(name))) {
      throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Agent tool list contains an unknown tool.'});
    }
    return [...new Set(names)].sort();
  }

  // The dashboard, OAuth discovery, and health endpoints never need the MCP
  // transport implementation. Share one initialization promise on the first
  // valid protocol request; retry initialization if loading fails.
  let transportPromise:Promise<ReturnType<typeof import('@modelcontextprotocol/node').toNodeHandler>>|undefined;
  function getNodeMcpHandler(){
    transportPromise??=Promise.all([
      import('@actionbridge/mcp-server/mcp-handler'),
      import('@modelcontextprotocol/node'),
    ]).then(([{createActionBridgeMcpHandler},{toNodeHandler}])=>{
      const handler=createActionBridgeMcpHandler({db:ctx.db,registry:ctx.registry,engine:ctx.toolEngine,
        onError:err=>app.log.error({err},'MCP handler error')});
      return toNodeHandler(handler,{onerror:err=>app.log.error({err},'MCP Node adapter error')});
    }).catch(err=>{transportPromise=undefined;throw err;});
    return transportPromise;
  }

  // --- RFC 9728 Protected Resource Metadata ---
  app.get('/.well-known/oauth-protected-resource', async (request, reply) => {
    const origin = resolveRequestOrigin(request, ctx);
    return reply.send(buildProtectedResourceMetadata(origin));
  });

  app.get('/.well-known/oauth-protected-resource/mcp', async (request, reply) => {
    const origin = resolveRequestOrigin(request, ctx);
    return reply.send(buildProtectedResourceMetadata(origin));
  });

  app.get('/.well-known/oauth-protected-resource/mcp/:slug', async (request, reply) => {
    const origin = resolveRequestOrigin(request, ctx);
    const { slug } = request.params as { slug: string };
    return reply.send(buildProtectedResourceMetadata(origin, slug));
  });

  // --- RFC 8414 Authorization Server Metadata ---
  app.get('/.well-known/oauth-authorization-server', async (request, reply) => {
    const origin = resolveRequestOrigin(request, ctx);
    return reply.send(buildAuthorizationServerMetadata(origin));
  });

  // --- RFC 7591 Dynamic Client Registration ---
  app.post('/oauth/register', async (request, reply) => {
    const parsed = z.object({
      client_name:z.string().trim().max(120).optional(),
      redirect_uris:z.array(z.string().max(2048)).min(1).max(10),
      grant_types:z.array(z.literal('authorization_code')).length(1).optional(),
      response_types:z.array(z.literal('code')).length(1).optional(),
      token_endpoint_auth_method:z.literal('none').optional(),
      scope:z.string().max(256).optional(),
    }).safeParse(request.body);
    if (!parsed.success) throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid public OAuth client registration.'});
    const registered = await registerDynamicOAuthClient(ctx.db,parsed.data);
    return reply.code(201).send(registered);
  });

  // --- OAuth 2.1 Authorization Endpoint (redirects to browser consent screen) ---
  app.get('/oauth/authorize', async (request, reply) => {
    const parsed = oauthApproveSchema.extend({response_type:z.literal('code')}).safeParse(request.query);
    if (!parsed.success) throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid OAuth authorization request.'});
    const q = parsed.data;
    const {client,scopes} = await validateRegisteredMcpClient(ctx.db,q.client_id,q.redirect_uri,q.scope,q.code_challenge);
    const origin = resolveRequestOrigin(request,ctx);
    const resource = validateResource(q.resource ?? origin+'/mcp',ctx);
    if (new URL(resource).origin !== origin) throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Resource origin must match the authorization server.'});
    const qs = new URLSearchParams({
      client_id:q.client_id, client_name:client.clientName, redirect_uri:q.redirect_uri,
      code_challenge:q.code_challenge, code_challenge_method:'S256', resource,
      scope:scopes.join(' '), ...(q.state ? {state:q.state}:{}),
    });
    return reply.redirect(`${ctx.getAppBaseUrl()}/oauth/consent?${qs.toString()}`);
  });

  // Every consent decision (including denial) revalidates the registered
  // client, exact redirect, requested scopes, and account-owned resource.
  async function validateConsent(request: FastifyRequest) {
    const auth = await requireSession(request,ctx.db);
    verifyCsrfRequest(request,auth.session,allowedOrigins);
    const parsed = oauthApproveSchema.safeParse(request.body);
    if (!parsed.success) throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid MCP consent request.'});
    const data = parsed.data;
    const {client,scopes} = await validateRegisteredMcpClient(ctx.db,data.client_id,data.redirect_uri,data.scope,data.code_challenge);
    const resource = validateResource(data.resource ?? resolveRequestOrigin(request,ctx)+'/mcp',ctx);
    const slug = new URL(resource).pathname.split('/')[2];
    const endpoints = await ctx.db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId,auth.user.id));
    const endpoint = data.endpointId ? endpoints.find(e=>e.id===data.endpointId) : slug ? endpoints.find(e=>e.slug===slug) : endpoints[0];
    if (!endpoint || !endpoint.enabled || (slug && endpoint.slug!==slug)) {
      throw new AppError({code:'FORBIDDEN',statusCode:403,safeMessage:'Requested MCP endpoint is not available to this account.'});
    }
    return {auth,data,client,scopes,resource,endpoint};
  }

  type ValidatedConsent = Awaited<ReturnType<typeof validateConsent>>;

  // Sign only the validated request, using the high-entropy HttpOnly session
  // cookie as a per-session key. A proof cannot move between sessions or
  // authorize another client, redirect, challenge, resource, scope or endpoint.
  function consentDigest(request: FastifyRequest, consent: ValidatedConsent, expiresAt: number): string {
    const secret = request.cookies?.[SESSION_COOKIE_NAME];
    if (!secret) throw new AppError({code:'UNAUTHORIZED',statusCode:401,safeMessage:'Authentication required.'});
    const {auth,data,client,scopes,resource,endpoint} = consent;
    const payload = JSON.stringify([
      'actionbridge-mcp-consent-v1', expiresAt, auth.session.id, auth.user.id,
      auth.user.email, client.clientId, client.clientName, data.redirect_uri,
      data.code_challenge, data.code_challenge_method, resource,
      [...scopes].sort(), data.state ?? '', endpoint.id, endpoint.name,
    ]);
    return createHmac('sha256', secret).update(payload).digest('base64url');
  }

  function requireConsentProof(request: FastifyRequest, consent: ValidatedConsent): void {
    const proof = consent.data.consentProof ?? '';
    const match = /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(proof);
    const expiresAt = match ? Number(match[1]) : 0;
    const now = Date.now();
    if (!match || expiresAt <= now || expiresAt > now + CONSENT_TTL_MS ||
        !constantTimeEqualStrings(match[2]!, consentDigest(request, consent, expiresAt))) {
      throw new AppError({code:'VALIDATION_ERROR',statusCode:409,safeMessage:'Consent expired or changed. Reload and review the authorization request again.'});
    }
  }

  app.post('/api/mcp/oauth/consent-info', async (request,reply) => {
    const consent = await validateConsent(request);
    const {auth,data,client,scopes,resource,endpoint} = consent;
    const expiresAt = Math.min(Date.now() + CONSENT_TTL_MS, auth.session.expiresAt.getTime());
    const consentProof = expiresAt + '.' + consentDigest(request, consent, expiresAt);
    return reply.header('Cache-Control','no-store').send({email:auth.user.email,clientName:client.clientName,clientId:client.clientId,redirectUri:data.redirect_uri,resource,scope:scopes.join(' '),endpointName:endpoint.name,consentProof});
  });

  app.post('/api/mcp/oauth/deny', async (request,reply) => {
    const consent = await validateConsent(request);
    requireConsentProof(request, consent);
    const {data} = consent;
    const redirect = new URL(data.redirect_uri);
    redirect.searchParams.delete('code');
    redirect.searchParams.set('error','access_denied');
    if (data.state) redirect.searchParams.set('state',data.state);
    return reply.header('Cache-Control','no-store').send({redirectUrl:redirect.toString()});
  });

  app.post('/api/mcp/oauth/approve', async (request,reply) => {
    const consent = await validateConsent(request);
    requireConsentProof(request, consent);
    const {auth,data,scopes,resource,endpoint} = consent;
    const code = await issueMcpAuthorizationCode(ctx.db,{
      clientId:data.client_id,userId:auth.user.id,endpointId:endpoint.id,
      redirectUri:data.redirect_uri,codeChallenge:data.code_challenge,codeChallengeMethod:data.code_challenge_method,
      resource,scopes,
    });
    const redirect = new URL(data.redirect_uri);
    redirect.searchParams.delete('error');
    redirect.searchParams.set('code',code);
    if (data.state) redirect.searchParams.set('state',data.state);
    return reply.header('Cache-Control','no-store').send({redirectUrl:redirect.toString(),code});
  });

  // --- OAuth 2.1 Token Exchange ---
  app.post('/oauth/token', async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, string | undefined>;
    if (body.grant_type !== 'authorization_code') {
      return reply.code(400).send({
        error: 'unsupported_grant_type',
        error_description: 'Only authorization_code grant_type is supported.',
      });
    }

    if (!body.code || !body.client_id || !body.redirect_uri || !body.code_verifier) {
      return reply.code(400).send({
        error: 'invalid_request',
        error_description: 'code, client_id, redirect_uri, and code_verifier are required.',
      });
    }

    const origin = resolveRequestOrigin(request, ctx);
    try {
      const tokens = await exchangeMcpAuthorizationCode(ctx.db, {
        code: body.code,
        clientId: body.client_id,
        redirectUri: body.redirect_uri,
        codeVerifier: body.code_verifier,
        resource: body.resource === undefined ? undefined : validateResource(body.resource,ctx),
        apiBaseUrl: origin,
        tokenTtlHours: Number(ctx.env.MCP_ACCESS_TOKEN_TTL_HOURS ?? '24'),
      });
      return reply.header('Cache-Control','no-store').header('Pragma','no-cache').send(tokens);
    } catch (err) {
      return reply.code(400).send({
        error: 'invalid_grant',
        error_description: err instanceof AppError ? err.safeMessage : 'Token exchange failed.',
      });
    }
  });

  // --- OAuth 2.1 Token Revocation (RFC 7009) ---
  app.post('/oauth/revoke', async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, string | undefined>;
    if (body.token) {
      await ctx.db
        .update(mcpAccessTokens)
        .set({ revokedAt: new Date() })
        .where(eq(mcpAccessTokens.tokenHash, hashToken(body.token)));
    }
    return reply.code(200).send({ ok: true });
  });

  // --- Dashboard MCP Management API ---
  app.get('/api/mcp/endpoints', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const endpoints = await ctx.db
      .select()
      .from(mcpEndpoints)
      .where(eq(mcpEndpoints.userId, auth.user.id));

    const base = ctx.getApiBaseUrl();
    return reply.send({
      endpoints: endpoints.map((ep) => ({
        ...ep,
        url: `${base}/mcp`,
        slugUrl: `${base}/mcp/${ep.slug}`,
        protectedResourceMetadataUrl: `${base}/.well-known/oauth-protected-resource/mcp`,
        authorizationServerMetadataUrl: `${base}/.well-known/oauth-authorization-server`,
      })),
    });
  });

  app.patch('/api/mcp/endpoints/:id', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { id } = request.params as { id: string };

    const parsed = patchEndpointSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const [updated] = await ctx.db
      .update(mcpEndpoints)
      .set({
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
        ...(parsed.data.allowedProviders !== undefined
          ? { allowedProviders: parsed.data.allowedProviders }
          : {}),
        ...(parsed.data.requireApprovalForWrites !== undefined
          ? { requireApprovalForWrites: parsed.data.requireApprovalForWrites }
          : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(mcpEndpoints.id, id), eq(mcpEndpoints.userId, auth.user.id)))
      .returning();

    if (!updated) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'MCP endpoint not found.',
      });
    }

    return reply.send({ endpoint: updated });
  });

  app.get('/api/mcp/endpoints/:id/diagnostics', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const { id } = request.params as { id: string };

    const [endpoint] = await ctx.db
      .select()
      .from(mcpEndpoints)
      .where(and(eq(mcpEndpoints.id, id), eq(mcpEndpoints.userId, auth.user.id)))
      .limit(1);

    if (!endpoint) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'MCP endpoint not found.',
      });
    }

    const now = new Date();
    const expiringCutoff = new Date(now.getTime() + EXPIRING_TOKEN_WINDOW_MS);
    const errorCutoff = new Date(now.getTime() - DIAGNOSTIC_RECENT_ERROR_WINDOW_MS);

    const [tokens, conns, policies, [lastMcpSuccess], [lastMcpRead], recentMcpErrors] = await Promise.all([
      ctx.db
        .select()
        .from(mcpAccessTokens)
        .where(
          and(
            eq(mcpAccessTokens.endpointId, endpoint.id),
            eq(mcpAccessTokens.userId, auth.user.id),
            isNull(mcpAccessTokens.revokedAt)
          )
        ),
      ctx.db
        .select()
        .from(providerConnections)
        .where(eq(providerConnections.userId, auth.user.id)),
      ctx.db.select().from(toolPolicies).where(eq(toolPolicies.endpointId, endpoint.id)),
      ctx.db
        .select({ toolName: executionLogs.toolName, createdAt: executionLogs.createdAt })
        .from(executionLogs)
        .where(and(eq(executionLogs.userId, auth.user.id), eq(executionLogs.source, 'mcp'), eq(executionLogs.status, 'success')))
        .orderBy(desc(executionLogs.createdAt))
        .limit(1),
      ctx.db
        .select({ toolName: executionLogs.toolName, createdAt: executionLogs.createdAt })
        .from(executionLogs)
        .where(
          and(
            eq(executionLogs.userId, auth.user.id),
            eq(executionLogs.source, 'mcp'),
            eq(executionLogs.actionType, 'read'),
            eq(executionLogs.status, 'success')
          )
        )
        .orderBy(desc(executionLogs.createdAt))
        .limit(1),
      ctx.db
        .select({
          toolName: executionLogs.toolName,
          provider: executionLogs.provider,
          status: executionLogs.status,
          errorCode: executionLogs.errorCode,
          safeErrorMessage: executionLogs.safeErrorMessage,
          createdAt: executionLogs.createdAt,
        })
        .from(executionLogs)
        .where(
          and(
            eq(executionLogs.userId, auth.user.id),
            eq(executionLogs.source, 'mcp'),
            inArray(executionLogs.status, ['failed', 'denied', 'rate_limited']),
            gt(executionLogs.createdAt, errorCutoff)
          )
        )
        .orderBy(desc(executionLogs.createdAt))
        .limit(5),
    ]);

    const connectedMap = new Map(
      // Saved HTTP step keys are not connected apps.
      conns.filter((c) => c.status === 'connected' && !c.provider.startsWith('http-key-')).map((c) => [c.provider, c])
    );
    const policyMap = new Map(policies.map((p) => [p.toolName, p]));

    const parsedAgent = z.object({ agent: z.string().uuid().optional() }).safeParse(request.query);
    if (!parsedAgent.success) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Invalid agent ID.' });
    const agent = tokens.find(t => t.id === parsedAgent.data.agent);
    if (parsedAgent.data.agent && (!agent || (agent.expiresAt && agent.expiresAt <= now))) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Agent unavailable or expired.' });
    }
    const registry = await registryFor(ctx.db, ctx.registry, auth.user.id);
    const access = registry.listTools().map(tool => ({
      name: tool.name, decision: toolAccess(tool, endpoint, policyMap.get(tool.name), connectedMap.get(tool.provider), agent),
    }));
    const runnableTools = access.filter(t => t.decision === 'Allowed' || t.decision === 'Approval required').map(t => t.name);

    const dbHealth = await ctx.dbHandle.healthCheck();
    const activeTokens = tokens.filter((t) => !t.expiresAt || t.expiresAt > now);
    const expiredTokensCount = tokens.length - activeTokens.length;
    const connectedTokens = activeTokens.filter((t) => Boolean(t.lastUsedAt));
    const expiringSoonTokens = activeTokens
      .filter((t) => Boolean(t.expiresAt && t.expiresAt <= expiringCutoff))
      .sort((a, b) => a.expiresAt!.getTime() - b.expiresAt!.getTime())
      .map((t) => ({
        id: t.id,
        name: t.name,
        tokenPrefix: t.tokenPrefix,
        expiresAt: t.expiresAt!.toISOString(),
        lastUsedAt: t.lastUsedAt ? t.lastUsedAt.toISOString() : null,
      }));
    const targetTokens = agent ? [agent] : activeTokens;
    const targetConnected = targetTokens.filter((t) => Boolean(t.lastUsedAt));
    const lastClientActivityMs = targetConnected.reduce<number | null>(
      (max, t) => (t.lastUsedAt && (max === null || t.lastUsedAt.getTime() > max) ? t.lastUsedAt.getTime() : max),
      null
    );
    const checks = buildDiagnosticChecks({
      endpointEnabled: endpoint.enabled,
      databaseOk: dbHealth.ok,
      connectedProvidersCount: connectedMap.size,
      activeTokensCount: activeTokens.length,
      expiredTokensCount,
      targetTokensCount: targetTokens.length,
      targetConnectedCount: targetConnected.length,
      discoverableToolsCount: runnableTools.length,
      expiringSoonTokens,
      lastMcpReadTool: lastMcpRead?.toolName ?? null,
      lastMcpSuccessTool: lastMcpSuccess?.toolName ?? null,
    });
    const base = ctx.getApiBaseUrl();

    return reply.header('Cache-Control', 'private, no-store').send({
      diagnostics: {
        checkedAt: now.toISOString(),
        transport: 'streamable-http',
        sdk: '@modelcontextprotocol/server@2.4.0',
        endpointEnabled: endpoint.enabled,
        endpointUrl: `${base}/mcp`,
        slugUrl: `${base}/mcp/${endpoint.slug}`,
        databaseHealthy: dbHealth.ok,
        activeTokensCount: activeTokens.length,
        connectedClientsCount: connectedTokens.length,
        expiredTokensCount,
        expiringSoonTokens,
        lastClientActivityAt: lastClientActivityMs !== null ? new Date(lastClientActivityMs).toISOString() : null,
        lastMcpSuccessAt: lastMcpSuccess ? lastMcpSuccess.createdAt.toISOString() : null,
        lastMcpReadAt: lastMcpRead ? lastMcpRead.createdAt.toISOString() : null,
        recentMcpErrors: recentMcpErrors.map((err) => ({
          ...err,
          createdAt: err.createdAt.toISOString(),
        })),
        checks,
        connectedProviders: Array.from(connectedMap.keys()),
        enabledPoliciesCount: policies.filter((p) => p.enabled).length,
        access,
        discoverableToolsCount: runnableTools.length,
        discoverableTools: runnableTools,
        oauthDiscoveryUrls: {
          protectedResource: `${base}/.well-known/oauth-protected-resource/mcp`,
          authorizationServer: `${base}/.well-known/oauth-authorization-server`,
        },
        warnings: [
          ...(!endpoint.enabled ? ['Endpoint is currently disabled.'] : []),
          ...(activeTokens.length === 0
            ? ['No active MCP access tokens exist. Create a token or authorize an OAuth client.']
            : []),
          ...(activeTokens.length > 0 && targetConnected.length === 0
            ? ['Active token exists, but no AI client has authenticated with it yet.']
            : []),
          ...(connectedMap.size === 0
            ? ['No provider integrations are connected yet. Connect a provider to expose tools.']
            : []),
          ...(expiringSoonTokens.length > 0
            ? [`${expiringSoonTokens.length} active token${expiringSoonTokens.length === 1 ? '' : 's'} will expire within 72 hours.`]
            : []),
        ],
      },
    });
  });

  app.get('/api/mcp/onboarding', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const now = new Date();
    const expiringCutoff = new Date(now.getTime() + EXPIRING_TOKEN_WINDOW_MS);

    const [
      [endpoint],
      conns,
      unrevokedTokens,
      allPolicies,
      [latestMcpCall],
      [latestMcpRead],
      [latestWorkspaceRead],
      registry,
    ] = await Promise.all([
      ctx.db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId, auth.user.id)).limit(1),
      ctx.db
        .select({
          provider: providerConnections.provider,
          status: providerConnections.status,
          scopes: providerConnections.scopes,
          externalAccountName: providerConnections.externalAccountName,
        })
        .from(providerConnections)
        .where(and(eq(providerConnections.userId, auth.user.id), eq(providerConnections.status, 'connected'))),
      ctx.db
        .select({
          id: mcpAccessTokens.id,
          name: mcpAccessTokens.name,
          tokenPrefix: mcpAccessTokens.tokenPrefix,
          expiresAt: mcpAccessTokens.expiresAt,
          lastUsedAt: mcpAccessTokens.lastUsedAt,
        })
        .from(mcpAccessTokens)
        .where(and(eq(mcpAccessTokens.userId, auth.user.id), isNull(mcpAccessTokens.revokedAt)))
        .orderBy(desc(mcpAccessTokens.lastUsedAt), desc(mcpAccessTokens.createdAt)),
      ctx.db.select().from(toolPolicies).where(eq(toolPolicies.userId, auth.user.id)),
      ctx.db
        .select({
          id: executionLogs.id,
          provider: executionLogs.provider,
          toolName: executionLogs.toolName,
          actionType: executionLogs.actionType,
          status: executionLogs.status,
          durationMs: executionLogs.durationMs,
          createdAt: executionLogs.createdAt,
        })
        .from(executionLogs)
        .where(and(eq(executionLogs.userId, auth.user.id), eq(executionLogs.source, 'mcp'), eq(executionLogs.status, 'success')))
        .orderBy(desc(executionLogs.createdAt))
        .limit(1),
      ctx.db
        .select({
          id: executionLogs.id,
          provider: executionLogs.provider,
          toolName: executionLogs.toolName,
          durationMs: executionLogs.durationMs,
          createdAt: executionLogs.createdAt,
        })
        .from(executionLogs)
        .where(
          and(
            eq(executionLogs.userId, auth.user.id),
            eq(executionLogs.source, 'mcp'),
            eq(executionLogs.actionType, 'read'),
            eq(executionLogs.status, 'success')
          )
        )
        .orderBy(desc(executionLogs.createdAt))
        .limit(1),
      ctx.db
        .select({
          id: executionLogs.id,
          provider: executionLogs.provider,
          toolName: executionLogs.toolName,
          durationMs: executionLogs.durationMs,
          createdAt: executionLogs.createdAt,
        })
        .from(executionLogs)
        .where(
          and(
            eq(executionLogs.userId, auth.user.id),
            eq(executionLogs.source, 'explorer'),
            eq(executionLogs.actionType, 'read'),
            eq(executionLogs.status, 'success')
          )
        )
        .orderBy(desc(executionLogs.createdAt))
        .limit(1),
      registryFor(ctx.db, ctx.registry, auth.user.id),
    ]);

    const connectedConns = conns.filter((c) => !c.provider.startsWith('http-key-'));
    const connMap = new Map(connectedConns.map((c) => [c.provider, c]));
    const endpointPolicies = endpoint ? allPolicies.filter((p) => p.endpointId === endpoint.id) : [];
    const policyMap = new Map(endpointPolicies.map((p) => [p.toolName, p]));

    const activeTokens = unrevokedTokens.filter((t) => !t.expiresAt || t.expiresAt > now);
    const expiredTokensCount = unrevokedTokens.length - activeTokens.length;
    const connectedTokens = activeTokens.filter((t) => Boolean(t.lastUsedAt));
    const latestUsedToken = [...connectedTokens].sort(
      (a, b) => b.lastUsedAt!.getTime() - a.lastUsedAt!.getTime()
    )[0];
    const expiringTokens = activeTokens
      .filter((t) => Boolean(t.expiresAt && t.expiresAt <= expiringCutoff))
      .sort((a, b) => a.expiresAt!.getTime() - b.expiresAt!.getTime())
      .map((t) => ({
        id: t.id,
        name: t.name,
        tokenPrefix: t.tokenPrefix,
        expiresAt: t.expiresAt!.toISOString(),
        lastUsedAt: t.lastUsedAt ? t.lastUsedAt.toISOString() : null,
      }));

    const recommendedReadTools = registry
      .listTools()
      .filter((tool) => {
        const conn = connMap.get(tool.provider);
        const policy = policyMap.get(tool.name);
        return (
          Boolean(conn) &&
          Boolean(policy?.enabled) &&
          hasRequiredScopes(tool, conn!.scopes ?? []).ok &&
          isZeroArgReadTool(tool)
        );
      })
      .slice(0, 6)
      .map((tool) => ({
        name: tool.name,
        title: tool.title,
        provider: tool.provider,
        displayName: registry.getProvider(tool.provider)?.displayName ?? tool.provider,
        samplePrompt: `Use ActionBridge to run "${tool.title}" (${tool.name}).`,
      }));

    const base = ctx.getApiBaseUrl();
    return reply.header('Cache-Control', 'private, no-store').send({
      endpointId: endpoint?.id ?? null,
      endpointEnabled: Boolean(endpoint?.enabled),
      endpointUrl: endpoint ? `${base}/mcp` : null,
      connectedProviders: connectedConns.map((c) => ({
        provider: c.provider,
        displayName: registry.getProvider(c.provider)?.displayName ?? c.provider,
        externalAccountName: c.externalAccountName ?? null,
      })),
      activeTokensCount: activeTokens.length,
      connectedClientsCount: connectedTokens.length,
      expiredTokensCount,
      expiringTokens,
      latestClientActivity: latestUsedToken
        ? {
            tokenId: latestUsedToken.id,
            tokenName: latestUsedToken.name,
            lastUsedAt: latestUsedToken.lastUsedAt!.toISOString(),
          }
        : null,
      latestMcpCall: latestMcpCall
        ? { ...latestMcpCall, createdAt: latestMcpCall.createdAt.toISOString() }
        : null,
      latestMcpRead: latestMcpRead
        ? { ...latestMcpRead, createdAt: latestMcpRead.createdAt.toISOString() }
        : null,
      latestWorkspaceRead: latestWorkspaceRead
        ? { ...latestWorkspaceRead, createdAt: latestWorkspaceRead.createdAt.toISOString() }
        : null,
      recommendedReadTools,
    });
  });

  app.post('/api/mcp/endpoints/:id/test-read', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { id } = request.params as { id: string };

    if (!z.string().uuid().safeParse(id).success) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'MCP endpoint not found.',
      });
    }

    const parsed = testReadSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Provide a valid read-only toolName and arguments object.',
      });
    }

    const [endpoint] = await ctx.db
      .select()
      .from(mcpEndpoints)
      .where(and(eq(mcpEndpoints.id, id), eq(mcpEndpoints.userId, auth.user.id)))
      .limit(1);

    if (!endpoint) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'MCP endpoint not found.',
      });
    }

    const registry = await registryFor(ctx.db, ctx.registry, auth.user.id);
    const tool = registry.getTool(parsed.data.toolName);
    if (!tool) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: `Unknown tool "${parsed.data.toolName}".`,
      });
    }

    if (tool.actionType !== 'read') {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Only read-only actions can be used for an onboarding test request.',
      });
    }

    const result = await ctx.toolEngine.executeTool({
      userId: auth.user.id,
      toolName: tool.name,
      rawArguments: parsed.data.arguments,
      source: 'explorer',
      endpointId: endpoint.id,
    });

    return reply.header('Cache-Control', 'private, no-store').send({
      ok: true,
      toolName: tool.name,
      provider: tool.provider,
      durationMs: result.durationMs,
      preview: redactSecrets(result.data),
    });
  });

  app.get('/api/mcp/tokens', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const rows = await ctx.db
      .select({
        id: mcpAccessTokens.id,
        endpointId: mcpAccessTokens.endpointId,
        clientId: mcpAccessTokens.clientId,
        name: mcpAccessTokens.name,
        tokenPrefix: mcpAccessTokens.tokenPrefix,
        audience: mcpAccessTokens.audience,
        scopes: mcpAccessTokens.scopes,
        allowedProviders: mcpAccessTokens.allowedProviders,
        allowedTools: mcpAccessTokens.allowedTools,
        maxCallsPerMinute: mcpAccessTokens.maxCallsPerMinute,
        expiresAt: mcpAccessTokens.expiresAt,
        revokedAt: mcpAccessTokens.revokedAt,
        lastUsedAt: mcpAccessTokens.lastUsedAt,
        createdAt: mcpAccessTokens.createdAt,
      })
      .from(mcpAccessTokens)
      .where(eq(mcpAccessTokens.userId, auth.user.id))
      .orderBy(desc(mcpAccessTokens.createdAt));

    return reply.send({ tokens: rows });
  });

  app.post('/api/mcp/tokens', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    const parsed = createTokenSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const endpoints = await ctx.db
      .select()
      .from(mcpEndpoints)
      .where(eq(mcpEndpoints.userId, auth.user.id));

    const endpoint = parsed.data.endpointId
      ? endpoints.find((e) => e.id === parsed.data.endpointId)
      : endpoints[0];

    if (!endpoint) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'MCP endpoint not found.',
      });
    }

    const origin = resolveRequestOrigin(request, ctx);
    const { tokenRecord, rawToken } = await mintPersonalMcpToken(ctx.db, {
      userId: auth.user.id,
      endpointId: endpoint.id,
      name: parsed.data.name,
      scopes: parsed.data.scopes,
      allowedProviders: parsed.data.allowedProviders,
      allowedTools: await validateAgentTools(auth.user.id, parsed.data.allowedTools),
      maxCallsPerMinute: parsed.data.maxCallsPerMinute,
      expiresInDays: parsed.data.expiresInDays,
      apiBaseUrl: origin,
    });

    return reply.code(201).send({
      token: {
        id: tokenRecord.id,
        name: tokenRecord.name,
        tokenPrefix: tokenRecord.tokenPrefix,
        audience: tokenRecord.audience,
        scopes: tokenRecord.scopes,
        allowedProviders: tokenRecord.allowedProviders,
        allowedTools: tokenRecord.allowedTools,
        maxCallsPerMinute: tokenRecord.maxCallsPerMinute,
        expiresAt: tokenRecord.expiresAt,
        createdAt: tokenRecord.createdAt,
      },
      plainToken: rawToken,
    });
  });

  // Owners can tighten or edit the per-credential tool list and call cap.
  // Scopes, provider restrictions and existing endpoint policy still apply.
  app.patch('/api/mcp/tokens/:id/profile', async (request,reply) => {
    const auth = await requireSession(request,ctx.db);
    verifyCsrfRequest(request,auth.session,allowedOrigins);
    const {id} = request.params as {id:string};
    const parsed = patchAgentProfileSchema.safeParse(request.body);
    if (!z.string().uuid().safeParse(id).success || !parsed.success) {
      throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid agent profile.'});
    }
    const allowedTools = await validateAgentTools(auth.user.id, parsed.data.allowedTools);
    const [updated] = await ctx.db.update(mcpAccessTokens).set({
      allowedTools,maxCallsPerMinute:parsed.data.maxCallsPerMinute,
    }).where(and(eq(mcpAccessTokens.id,id),eq(mcpAccessTokens.userId,auth.user.id),
      isNull(mcpAccessTokens.revokedAt),or(isNull(mcpAccessTokens.expiresAt),gt(mcpAccessTokens.expiresAt,new Date())),
    )).returning({id:mcpAccessTokens.id,allowedTools:mcpAccessTokens.allowedTools,maxCallsPerMinute:mcpAccessTokens.maxCallsPerMinute});
    if (!updated) throw new AppError({code:'NOT_FOUND',statusCode:404,safeMessage:'Active credential not found.'});
    return reply.header('Cache-Control','no-store').send({profile:updated});
  });

  app.delete('/api/mcp/tokens/:id', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { id } = request.params as { id: string };

    const updated = await ctx.db
      .update(mcpAccessTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(mcpAccessTokens.id, id), eq(mcpAccessTokens.userId, auth.user.id)))
      .returning({ id: mcpAccessTokens.id });

    if (updated.length === 0) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'MCP token not found.',
      });
    }

    return reply.send({ ok: true, revokedTokenId: id });
  });

  app.get('/api/mcp/tools', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const [endpoint] = await ctx.db
      .select()
      .from(mcpEndpoints)
      .where(eq(mcpEndpoints.userId, auth.user.id))
      .limit(1);

    if (!endpoint) {
      return reply.send({ tools: [] });
    }

    const [policies, connections] = await Promise.all([
      ctx.db.select().from(toolPolicies).where(eq(toolPolicies.endpointId, endpoint.id)),
      ctx.db
        .select({ provider: providerConnections.provider, status: providerConnections.status, scopes: providerConnections.scopes })
        .from(providerConnections)
        .where(eq(providerConnections.userId, auth.user.id)),
    ]);

    const policyMap = new Map(policies.map((p) => [p.toolName, p]));
    const connMap = new Map(connections.map((c) => [c.provider, c]));

    const registry = await registryFor(ctx.db, ctx.registry, auth.user.id);
    const tools = registry.listCatalog().map((item) => {
      const policy = policyMap.get(item.name);
      const conn = connMap.get(item.provider);
      const toolDef = registry.getTool(item.name)!;
      const scopeCheck =
        conn && conn.status === 'connected'
          ? hasRequiredScopes(toolDef, conn.scopes ?? [])
          : { ok: false, missingScopes: item.requiredScopes };

      return {
        ...item,
        enabled: Boolean(policy?.enabled),
        requireApproval: policy?.requireApproval ?? item.requiresApprovalByDefault,
        maxCallsPerMinute: policy?.maxCallsPerMinute ?? 30,
        connected: conn?.status === 'connected',
        scopesSatisfied: scopeCheck.ok,
        missingScopes: scopeCheck.missingScopes,
      };
    });

    return reply.header('Cache-Control', 'private, no-store').send({ endpointId: endpoint.id, tools });
  });

  app.get('/api/mcp/profiles', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const registry = await registryFor(ctx.db, ctx.registry, auth.user.id);
    const profiles = listPermissionProfiles(registry.listCatalog());
    return reply.header('Cache-Control', 'private, no-store').send({ profiles });
  });

  app.post('/api/mcp/simulate', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    const parsed = simulatePermissionsSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const {
      endpointId: requestedEndpointId,
      tokenId,
      profileId,
      customConfig,
      toolNames,
      provider,
      actionType,
      includeConnectionChecks,
    } = parsed.data;

    const now = new Date();
    const registry = await registryFor(ctx.db, ctx.registry, auth.user.id);
    const catalog = registry.listCatalog();

    let requestedToolSet: Set<string> | null = null;
    if (toolNames !== undefined) {
      const unknown = toolNames.filter((name) => !registry.getTool(name));
      if (unknown.length > 0) {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          safeMessage: `Unknown tool name(s): ${unknown.slice(0, 5).join(', ')}.`,
        });
      }
      requestedToolSet = new Set(toolNames);
    }

    let tokenRecord: typeof mcpAccessTokens.$inferSelect | null = null;
    if (tokenId) {
      const [found] = await ctx.db
        .select()
        .from(mcpAccessTokens)
        .where(and(eq(mcpAccessTokens.id, tokenId), eq(mcpAccessTokens.userId, auth.user.id)))
        .limit(1);
      if (!found) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          safeMessage: 'MCP token not found.',
        });
      }
      tokenRecord = found;
    }

    const targetEndpointId = requestedEndpointId ?? tokenRecord?.endpointId;
    let endpoint: typeof mcpEndpoints.$inferSelect | null = null;
    if (targetEndpointId) {
      const [foundEp] = await ctx.db
        .select()
        .from(mcpEndpoints)
        .where(and(eq(mcpEndpoints.id, targetEndpointId), eq(mcpEndpoints.userId, auth.user.id)))
        .limit(1);
      if (!foundEp) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          safeMessage: 'MCP endpoint not found.',
        });
      }
      endpoint = foundEp;
    } else {
      const [defaultEp] = await ctx.db
        .select()
        .from(mcpEndpoints)
        .where(eq(mcpEndpoints.userId, auth.user.id))
        .limit(1);
      endpoint = defaultEp ?? null;
    }

    const [policies, connections] = await Promise.all([
      endpoint
        ? ctx.db.select().from(toolPolicies).where(eq(toolPolicies.endpointId, endpoint.id))
        : Promise.resolve([]),
      ctx.db
        .select({
          provider: providerConnections.provider,
          status: providerConnections.status,
          scopes: providerConnections.scopes,
        })
        .from(providerConnections)
        .where(eq(providerConnections.userId, auth.user.id)),
    ]);

    const policyMap = new Map(policies.map((p) => [p.toolName, p]));
    const connMap = new Map(connections.map((c) => [c.provider, c]));

    let subject: {
      kind: 'token' | 'profile' | 'custom';
      id: string;
      label: string;
      tokenPrefix?: string;
      scopes: string[];
      allowedProviders: string[];
      allowedTools: string[] | null;
      maxCallsPerMinute: number | null;
    };
    let credentialState: {
      available: boolean;
      unavailableReason?: string;
      wrongEndpoint?: boolean;
      scopes: string[];
      allowedProviders: string[];
      allowedTools: string[] | null;
      maxCallsPerMinute: number | null;
    };

    if (tokenRecord) {
      const wrongEndpoint = Boolean(endpoint && tokenRecord.endpointId !== endpoint.id);
      const revoked = Boolean(tokenRecord.revokedAt);
      const expired = Boolean(tokenRecord.expiresAt && tokenRecord.expiresAt <= now);
      const available = !wrongEndpoint && !revoked && !expired;
      const unavailableReason = revoked
        ? 'This client token has been revoked.'
        : expired
          ? 'This client token has expired.'
          : wrongEndpoint
            ? 'This client token belongs to a different MCP endpoint.'
            : undefined;
      subject = {
        kind: 'token',
        id: tokenRecord.id,
        label: tokenRecord.name,
        tokenPrefix: tokenRecord.tokenPrefix,
        scopes: tokenRecord.scopes,
        allowedProviders: tokenRecord.allowedProviders,
        allowedTools: tokenRecord.allowedTools,
        maxCallsPerMinute: tokenRecord.maxCallsPerMinute,
      };
      credentialState = {
        available,
        unavailableReason,
        wrongEndpoint,
        scopes: tokenRecord.scopes,
        allowedProviders: tokenRecord.allowedProviders,
        allowedTools: tokenRecord.allowedTools,
        maxCallsPerMinute: tokenRecord.maxCallsPerMinute,
      };
    } else if (profileId) {
      const resolved = resolvePermissionProfile(profileId, catalog);
      const override = profileId === 'custom' && customConfig ? customConfig : null;
      const validatedTools = override
        ? await validateAgentTools(auth.user.id, override.allowedTools)
        : resolved.allowedTools;
      subject = {
        kind: 'profile',
        id: resolved.id,
        label: resolved.name,
        scopes: override ? override.scopes : resolved.scopes,
        allowedProviders: override ? override.allowedProviders : resolved.allowedProviders,
        allowedTools: validatedTools,
        maxCallsPerMinute: override ? override.maxCallsPerMinute : resolved.maxCallsPerMinute,
      };
      credentialState = {
        available: true,
        scopes: subject.scopes,
        allowedProviders: subject.allowedProviders,
        allowedTools: subject.allowedTools,
        maxCallsPerMinute: subject.maxCallsPerMinute,
      };
    } else if (customConfig) {
      const validatedTools = await validateAgentTools(auth.user.id, customConfig.allowedTools);
      subject = {
        kind: 'custom',
        id: 'custom',
        label: 'Custom configuration',
        scopes: customConfig.scopes,
        allowedProviders: customConfig.allowedProviders,
        allowedTools: validatedTools,
        maxCallsPerMinute: customConfig.maxCallsPerMinute,
      };
      credentialState = {
        available: true,
        scopes: subject.scopes,
        allowedProviders: subject.allowedProviders,
        allowedTools: subject.allowedTools,
        maxCallsPerMinute: subject.maxCallsPerMinute,
      };
    } else {
      const fallback = resolvePermissionProfile('custom', catalog);
      subject = {
        kind: 'profile',
        id: fallback.id,
        label: fallback.name,
        scopes: fallback.scopes,
        allowedProviders: fallback.allowedProviders,
        allowedTools: fallback.allowedTools,
        maxCallsPerMinute: fallback.maxCallsPerMinute,
      };
      credentialState = {
        available: true,
        scopes: subject.scopes,
        allowedProviders: subject.allowedProviders,
        allowedTools: subject.allowedTools,
        maxCallsPerMinute: subject.maxCallsPerMinute,
      };
    }

    const candidateTools = catalog.filter((item) => {
      if (requestedToolSet && !requestedToolSet.has(item.name)) return false;
      if (provider && provider !== 'all' && item.provider !== provider) return false;
      if (actionType && item.actionType !== actionType) return false;
      return true;
    });

    const results = candidateTools.map((item) => {
      const toolDef = registry.getTool(item.name)!;
      const conn = connMap.get(item.provider) ?? null;
      const policy = policyMap.get(item.name) ?? null;
      const scopeCheck =
        item.provider === 'http'
          ? { ok: true, missingScopes: [] }
          : conn && conn.status === 'connected'
            ? hasRequiredScopes(toolDef, conn.scopes ?? [])
            : { ok: false, missingScopes: item.requiredScopes };

      return simulateToolPermission({
        tool: {
          name: item.name,
          title: item.title,
          provider: item.provider,
          actionType: item.actionType,
          requiresApprovalByDefault: item.requiresApprovalByDefault,
          requiredScopes: item.requiredScopes,
        },
        providerDisplayName: registry.getProvider(item.provider)?.displayName ?? item.provider,
        endpoint: endpoint
          ? {
              enabled: endpoint.enabled,
              allowedProviders: endpoint.allowedProviders,
              requireApprovalForWrites: endpoint.requireApprovalForWrites,
            }
          : null,
        policy: policy
          ? {
              enabled: policy.enabled,
              requireApproval: policy.requireApproval,
              maxCallsPerMinute: policy.maxCallsPerMinute,
            }
          : null,
        credential: credentialState,
        connection: conn ? { status: conn.status, scopes: conn.scopes ?? [] } : null,
        scopeCheck,
        includeConnectionChecks,
      });
    });

    let allowed = 0;
    let approvalRequired = 0;
    let blocked = 0;
    for (const row of results) {
      if (row.decision === 'allowed') allowed += 1;
      else if (row.decision === 'approval_required') approvalRequired += 1;
      else blocked += 1;
    }

    return reply.header('Cache-Control', 'no-store').send({
      subject,
      includeConnectionChecks,
      summary: {
        total: results.length,
        allowed,
        approvalRequired,
        blocked,
      },
      results,
    });
  });

  app.patch('/api/mcp/tools/:toolName', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { toolName } = request.params as { toolName: string };

    const tool = (await registryFor(ctx.db, ctx.registry, auth.user.id)).getTool(toolName);
    if (!tool) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: `Unknown tool "${toolName}".`,
      });
    }

    const parsed = patchToolPolicySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const endpoints = await ctx.db
      .select()
      .from(mcpEndpoints)
      .where(eq(mcpEndpoints.userId, auth.user.id));

    const endpoint = parsed.data.endpointId
      ? endpoints.find((e) => e.id === parsed.data.endpointId)
      : endpoints[0];

    if (!endpoint) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'MCP endpoint not found.',
      });
    }

    const [existing] = await ctx.db
      .select()
      .from(toolPolicies)
      .where(and(eq(toolPolicies.endpointId, endpoint.id), eq(toolPolicies.toolName, toolName)))
      .limit(1);

    const now = new Date();
    const nextEnabled = parsed.data.enabled ?? existing?.enabled ?? false;
    const nextRequireApproval =
      parsed.data.requireApproval ?? existing?.requireApproval ?? tool.requiresApprovalByDefault;
    const nextMaxCalls = parsed.data.maxCallsPerMinute ?? existing?.maxCallsPerMinute ?? 30;

    const [saved] = await ctx.db
      .insert(toolPolicies)
      .values({
        userId: auth.user.id,
        endpointId: endpoint.id,
        provider: tool.provider,
        toolName: tool.name,
        enabled: nextEnabled,
        requireApproval: nextRequireApproval,
        maxCallsPerMinute: nextMaxCalls,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [toolPolicies.endpointId, toolPolicies.toolName],
        set: {
          ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
          ...(parsed.data.requireApproval !== undefined ? { requireApproval: parsed.data.requireApproval } : {}),
          ...(parsed.data.maxCallsPerMinute !== undefined ? { maxCallsPerMinute: parsed.data.maxCallsPerMinute } : {}),
          updatedAt: now,
        },
      })
      .returning();

    if (tool.provider.startsWith('mcp-') && parsed.data.enabled) await markToolReviewed(ctx.db, auth.user.id, toolName);

    return reply.send({ policy: saved });
  });

  // --- Remote Streamable HTTP MCP Endpoint (/mcp & /mcp/:slug) ---
  async function handleMcpEndpoint(
    request: FastifyRequest,
    reply: FastifyReply,
    slug?: string
  ) {
    const origin = resolveRequestOrigin(request, ctx);
    const resourceMetadataUrl = slug
      ? `${origin}/.well-known/oauth-protected-resource/mcp/${slug}`
      : `${origin}/.well-known/oauth-protected-resource/mcp`;

    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      reply
        .code(401)
        .header(
          'WWW-Authenticate',
          `Bearer error="invalid_token", resource_metadata="${resourceMetadataUrl}"`
        );
      return reply.send({
        error: 'invalid_token',
        error_description: 'Bearer access token required for MCP endpoint.',
      });
    }

    const rawToken = authHeader.slice('Bearer '.length).trim();
    const expectedAudiences = slug
      ? [`${origin}/mcp/${slug}`]
      : [`${origin}/mcp`, `${ctx.getApiBaseUrl().replace(/\/$/, '')}/mcp`];

    let verified;
    try {
      verified = await verifyMcpBearerToken(ctx.db, rawToken, origin, expectedAudiences);
    } catch (err) {
      const configuredBase = ctx.getApiBaseUrl().replace(/\/$/, '');
      if (configuredBase !== origin) {
        try {
          verified = await verifyMcpBearerToken(
            ctx.db,
            rawToken,
            configuredBase,
            slug ? [`${configuredBase}/mcp/${slug}`] : [`${configuredBase}/mcp`]
          );
        } catch (fallbackErr) {
          reply
            .code(401)
            .header(
              'WWW-Authenticate',
              `Bearer error="invalid_token", resource_metadata="${resourceMetadataUrl}"`
            );
          return reply.send({
            error: 'invalid_token',
            error_description:
              fallbackErr instanceof Error ? fallbackErr.message : 'MCP token validation failed.',
          });
        }
      } else {
        const {OAuthError,OAuthErrorCode}=await import('@modelcontextprotocol/server');
        const errorCode = err instanceof OAuthError ? err.code : OAuthErrorCode.InvalidToken;
        reply
          .code(401)
          .header(
            'WWW-Authenticate',
            `Bearer error="${errorCode}", resource_metadata="${resourceMetadataUrl}"`
          );
        return reply.send({
          error: errorCode,
          error_description:
            err instanceof Error ? err.message : 'MCP token validation failed.',
        });
      }
    }

    if (slug) {
      const [ep] = await ctx.db
        .select()
        .from(mcpEndpoints)
        .where(
          and(
            eq(mcpEndpoints.slug, slug),
            eq(mcpEndpoints.id, verified.principal.endpointId)
          )
        )
        .limit(1);

      if (!ep) {
        return reply.code(403).send({
          error: 'forbidden',
          error_description: 'Token is not authorized for this MCP endpoint slug.',
        });
      }
    }

    // Resolve the deferred transport before hijacking; a failed import can
    // still be handled by Fastify's normal error response.
    const nodeMcpHandler=await getNodeMcpHandler();
    // Preserve CORS / security headers set by Fastify hooks before hijacking the socket
    const fastifyHeaders = reply.getHeaders();
    for (const [k, v] of Object.entries(fastifyHeaders)) {
      if (v !== undefined) {
        reply.raw.setHeader(k, v as any);
      }
    }

    const reqWithAuth = request.raw as typeof request.raw & {
      auth?: typeof verified.authInfo;
    };
    reqWithAuth.auth = verified.authInfo;

    reply.hijack();
    await nodeMcpHandler(reqWithAuth, reply.raw, request.body);
  }

  for (const method of ['POST', 'GET', 'DELETE'] as const) {
    app.route({
      method,
      url: '/mcp',
      handler: (req, reply) => handleMcpEndpoint(req, reply),
    });
    app.route({
      method,
      url: '/mcp/:slug',
      handler: (req, reply) =>
        handleMcpEndpoint(req, reply, (req.params as { slug: string }).slug),
    });
  }
}
