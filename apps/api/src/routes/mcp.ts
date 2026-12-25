import { createHmac } from 'node:crypto';
import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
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
import { AppError, constantTimeEqualStrings, CUSTOM_PROVIDER_PATTERN, hashToken, PROVIDER_IDS, type CustomProviderId } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, SESSION_COOKIE_NAME, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';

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
const agentToolList = z.array(z.string().min(1).max(128)).max(250).nullable();
const agentCallLimit = z.number().int().min(1).max(300).nullable();
const createTokenSchema = z.object({
  endpointId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(['mcp:read', 'mcp:write', 'mcp:tools'])).default(['mcp:tools']),
  allowedProviders: z.array(providerId).max(40).default([]),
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
  allowedProviders: z.array(providerId).max(40).optional(),
  requireApprovalForWrites: z.boolean().optional(),
});

const patchToolPolicySchema = z.object({
  endpointId: z.string().uuid().optional(),
  enabled: z.boolean().optional(),
  requireApproval: z.boolean().optional(),
  maxCallsPerMinute: z.number().int().min(1).max(300).optional(),
});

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

    const [tokens, conns, policies] = await Promise.all([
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
    ]);

    const connectedMap = new Map(
      // Saved HTTP step keys are not connected apps.
      conns.filter((c) => c.status === 'connected' && !c.provider.startsWith('http-key-')).map((c) => [c.provider, c])
    );
    const policyMap = new Map(policies.map((p) => [p.toolName, p]));

    const parsedAgent = z.object({ agent: z.string().uuid().optional() }).safeParse(request.query);
    if (!parsedAgent.success) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Invalid agent ID.' });
    const agent = tokens.find(t => t.id === parsedAgent.data.agent);
    if (parsedAgent.data.agent && (!agent || (agent.expiresAt && agent.expiresAt <= new Date()))) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Agent unavailable or expired.' });
    }
    const registry = await registryFor(ctx.db, ctx.registry, auth.user.id);
    const access = registry.listTools().map(tool => ({
      name: tool.name, decision: toolAccess(tool, endpoint, policyMap.get(tool.name), connectedMap.get(tool.provider), agent),
    }));
    const runnableTools = access.filter(t => t.decision === 'Allowed' || t.decision === 'Approval required').map(t => t.name);

    const dbHealth = await ctx.dbHandle.healthCheck();
    const activeTokens = tokens.filter((t) => !t.expiresAt || t.expiresAt > new Date());
    const base = ctx.getApiBaseUrl();

    return reply.send({
      diagnostics: {
        checkedAt: new Date().toISOString(),
        transport: 'streamable-http',
        sdk: '@modelcontextprotocol/server@2.4.0',
        endpointEnabled: endpoint.enabled,
        endpointUrl: `${base}/mcp`,
        slugUrl: `${base}/mcp/${endpoint.slug}`,
        databaseHealthy: dbHealth.ok,
        activeTokensCount: activeTokens.length,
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
          ...(connectedMap.size === 0
            ? ['No provider integrations are connected yet. Connect a provider to expose tools.']
            : []),
        ],
      },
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
