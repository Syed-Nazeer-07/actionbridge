import { and, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  mcpAccessTokens,
  mcpEndpoints,
  mcpOauthClients,
  providerConnections,
  toolPolicies,
} from '@actionbridge/db';
import {
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  createActionBridgeMcpHandler,
  exchangeMcpAuthorizationCode,
  issueMcpAuthorizationCode,
  isValidRedirectUri,
  mintPersonalMcpToken,
  normalizeResourceUri,
  registerDynamicOAuthClient,
  verifyMcpBearerToken,
} from '@actionbridge/mcp-server';
import { hasRequiredScopes } from '@actionbridge/providers';
import { AppError, hashToken, PROVIDER_IDS } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';

function resolveRequestOrigin(request: FastifyRequest, fallbackBaseUrl: string): string {
  const host = request.headers.host;
  if (!host) return fallbackBaseUrl.replace(/\/$/, '');
  const protoHeader = request.headers['x-forwarded-proto'];
  const proto =
    typeof protoHeader === 'string'
      ? protoHeader.split(',')[0]!.trim()
      : fallbackBaseUrl.startsWith('https://')
        ? 'https'
        : 'http';
  return `${proto}://${host}`;
}

const createTokenSchema = z.object({
  endpointId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(['mcp:read', 'mcp:write', 'mcp:tools'])).default(['mcp:tools']),
  allowedProviders: z.array(z.enum(PROVIDER_IDS)).default([]),
  expiresInDays: z.number().int().min(1).max(365).default(90),
});

const patchEndpointSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  allowedProviders: z.array(z.enum(PROVIDER_IDS)).optional(),
  requireApprovalForWrites: z.boolean().optional(),
});

const patchToolPolicySchema = z.object({
  endpointId: z.string().uuid().optional(),
  enabled: z.boolean().optional(),
  requireApproval: z.boolean().optional(),
  maxCallsPerMinute: z.number().int().min(1).max(300).optional(),
});

const oauthApproveSchema = z.object({
  client_id: z.string().min(1),
  redirect_uri: z.string().url(),
  code_challenge: z.string().min(10),
  code_challenge_method: z.literal('S256'),
  resource: z.string().url().optional(),
  scope: z.string().default('mcp:tools'),
  state: z.string().optional(),
  endpointId: z.string().uuid().optional(),
});

export async function registerMcpRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);

  const mcpHandler = createActionBridgeMcpHandler({
    db: ctx.db,
    registry: ctx.registry,
    engine: ctx.toolEngine,
    onError: (err) => {
      app.log.error({ err }, 'MCP handler error');
    },
  });
  const nodeMcpHandler = toNodeHandler(mcpHandler, {
    onerror: (err) => {
      app.log.error({ err }, 'MCP Node adapter error');
    },
  });

  // --- RFC 9728 Protected Resource Metadata ---
  app.get('/.well-known/oauth-protected-resource', async (request, reply) => {
    const origin = resolveRequestOrigin(request, ctx.getApiBaseUrl());
    return reply.send(buildProtectedResourceMetadata(origin));
  });

  app.get('/.well-known/oauth-protected-resource/mcp', async (request, reply) => {
    const origin = resolveRequestOrigin(request, ctx.getApiBaseUrl());
    return reply.send(buildProtectedResourceMetadata(origin));
  });

  app.get('/.well-known/oauth-protected-resource/mcp/:slug', async (request, reply) => {
    const origin = resolveRequestOrigin(request, ctx.getApiBaseUrl());
    const { slug } = request.params as { slug: string };
    return reply.send(buildProtectedResourceMetadata(origin, slug));
  });

  // --- RFC 8414 Authorization Server Metadata ---
  app.get('/.well-known/oauth-authorization-server', async (request, reply) => {
    const origin = resolveRequestOrigin(request, ctx.getApiBaseUrl());
    return reply.send(buildAuthorizationServerMetadata(origin));
  });

  // --- RFC 7591 Dynamic Client Registration ---
  app.post('/oauth/register', async (request, reply) => {
    const body = (request.body ?? {}) as {
      client_name?: string;
      redirect_uris?: string[];
      grant_types?: string[];
      scope?: string;
    };
    const registered = await registerDynamicOAuthClient(ctx.db, {
      client_name: body.client_name,
      redirect_uris: body.redirect_uris ?? [],
      grant_types: body.grant_types,
      scope: body.scope,
    });
    return reply.code(201).send(registered);
  });

  // --- OAuth 2.1 Authorization Endpoint (redirects to browser consent screen) ---
  app.get('/oauth/authorize', async (request, reply) => {
    const q = request.query as Record<string, string | undefined>;
    if (!q.client_id || !q.redirect_uri || q.response_type !== 'code') {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Missing client_id, redirect_uri, or response_type=code.',
      });
    }

    if (!isValidRedirectUri(q.redirect_uri)) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Invalid redirect_uri.',
      });
    }

    if (q.code_challenge_method !== 'S256' || !q.code_challenge) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'PKCE S256 code_challenge is required.',
      });
    }

    const [client] = await ctx.db
      .select()
      .from(mcpOauthClients)
      .where(eq(mcpOauthClients.clientId, q.client_id))
      .limit(1);

    if (client && !client.redirectUris.includes(q.redirect_uri)) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'redirect_uri is not registered for this client_id.',
      });
    }

    const origin = resolveRequestOrigin(request, ctx.getApiBaseUrl());
    const qs = new URLSearchParams({
      client_id: q.client_id,
      client_name: client?.clientName ?? 'MCP Client',
      redirect_uri: q.redirect_uri,
      code_challenge: q.code_challenge,
      code_challenge_method: 'S256',
      resource: q.resource ?? `${origin}/mcp`,
      scope: q.scope ?? 'mcp:tools',
      ...(q.state ? { state: q.state } : {}),
    });

    return reply.redirect(`${ctx.getAppBaseUrl()}/oauth/consent?${qs.toString()}`);
  });

  // --- Consent approval POST from logged-in user ---
  app.post('/api/mcp/oauth/approve', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    const parsed = oauthApproveSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const [client] = await ctx.db
      .select()
      .from(mcpOauthClients)
      .where(eq(mcpOauthClients.clientId, parsed.data.client_id))
      .limit(1);

    if (client && !client.redirectUris.includes(parsed.data.redirect_uri)) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'redirect_uri is not registered for this client_id.',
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
        safeMessage: 'No MCP endpoint found for user.',
      });
    }

    const origin = resolveRequestOrigin(request, ctx.getApiBaseUrl());
    const resource = parsed.data.resource ?? `${origin}/mcp`;

    const code = await issueMcpAuthorizationCode(ctx.db, {
      clientId: parsed.data.client_id,
      userId: auth.user.id,
      endpointId: endpoint.id,
      redirectUri: parsed.data.redirect_uri,
      codeChallenge: parsed.data.code_challenge,
      codeChallengeMethod: parsed.data.code_challenge_method,
      resource,
      scopes: parsed.data.scope.split(/\s+/).filter(Boolean),
    });

    const redirect = new URL(parsed.data.redirect_uri);
    redirect.searchParams.set('code', code);
    if (parsed.data.state) {
      redirect.searchParams.set('state', parsed.data.state);
    }

    return reply.send({ redirectUrl: redirect.toString(), code });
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

    const origin = resolveRequestOrigin(request, ctx.getApiBaseUrl());
    try {
      const tokens = await exchangeMcpAuthorizationCode(ctx.db, {
        code: body.code,
        clientId: body.client_id,
        redirectUri: body.redirect_uri,
        codeVerifier: body.code_verifier,
        resource: body.resource,
        apiBaseUrl: origin,
        tokenTtlHours: Number(ctx.env.MCP_ACCESS_TOKEN_TTL_HOURS ?? '24'),
      });
      return reply.send(tokens);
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
      conns.filter((c) => c.status === 'connected').map((c) => [c.provider, c])
    );
    const policyMap = new Map(policies.map((p) => [p.toolName, p]));

    const runnableTools: string[] = [];
    for (const tool of ctx.registry.listTools()) {
      const policy = policyMap.get(tool.name);
      const conn = connectedMap.get(tool.provider);
      if (
        endpoint.enabled &&
        (endpoint.allowedProviders.length === 0 ||
          endpoint.allowedProviders.includes(tool.provider)) &&
        policy?.enabled &&
        conn &&
        hasRequiredScopes(tool, conn.scopes ?? []).ok
      ) {
        runnableTools.push(tool.name);
      }
    }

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

    const origin = resolveRequestOrigin(request, ctx.getApiBaseUrl());
    const { tokenRecord, rawToken } = await mintPersonalMcpToken(ctx.db, {
      userId: auth.user.id,
      endpointId: endpoint.id,
      name: parsed.data.name,
      scopes: parsed.data.scopes,
      allowedProviders: parsed.data.allowedProviders,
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
        expiresAt: tokenRecord.expiresAt,
        createdAt: tokenRecord.createdAt,
      },
      plainToken: rawToken,
    });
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
        .select()
        .from(providerConnections)
        .where(eq(providerConnections.userId, auth.user.id)),
    ]);

    const policyMap = new Map(policies.map((p) => [p.toolName, p]));
    const connMap = new Map(connections.map((c) => [c.provider, c]));

    const tools = ctx.registry.listCatalog().map((item) => {
      const policy = policyMap.get(item.name);
      const conn = connMap.get(item.provider);
      const toolDef = ctx.registry.getTool(item.name)!;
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

    return reply.send({ endpointId: endpoint.id, tools });
  });

  app.patch('/api/mcp/tools/:toolName', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { toolName } = request.params as { toolName: string };

    const tool = ctx.registry.getTool(toolName);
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

    return reply.send({ policy: saved });
  });

  // --- Remote Streamable HTTP MCP Endpoint (/mcp & /mcp/:slug) ---
  async function handleMcpEndpoint(
    request: FastifyRequest,
    reply: FastifyReply,
    slug?: string
  ) {
    const origin = resolveRequestOrigin(request, ctx.getApiBaseUrl());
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
        const errorCode =
          err instanceof OAuthError ? err.code : OAuthErrorCode.InvalidToken;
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
