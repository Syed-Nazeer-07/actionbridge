import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  buildConnectionAad,
  buildOAuthStateAad,
  executionLogs,
  mcpEndpoints,
  oauthStates,
  providerConnections,
} from '@actionbridge/db';
import { hasRequiredScopes } from '@actionbridge/providers';
import {
  AppError,
  computeCodeChallengeS256,
  decryptSecret,
  encryptSecret,
  generateCodeVerifier,
  generateRandomToken,
  hashToken,
  PROVIDER_IDS,
  type ProviderId,
} from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';

const providerParamSchema = z.enum(PROVIDER_IDS);

const startOAuthBodySchema = z
  .object({
    includeWriteScopes: z.boolean().default(false),
    extraScopes: z.array(z.string()).optional(),
  })
  .optional();

const connectTokenSchema = z.object({
  authMethod: z.enum(['pat', 'bot_token', 'api_key']),
  token: z.string().trim().min(6).max(4096),
  scopes: z.array(z.string()).optional(),
});

async function savedConnection(ctx: ApiContext, userId: string, provider: ProviderId) {
  const [row] = await ctx.db.select().from(providerConnections)
    .where(and(eq(providerConnections.userId, userId), eq(providerConnections.provider, provider))).limit(1);
  return row;
}

/** Reconnecting the same account keeps where its approval notices go. */
function keptSettings(existing: Awaited<ReturnType<typeof savedConnection>>, accountId: string | null | undefined) {
  const target = existing?.metadata?.noticeTarget;
  return typeof target === 'string' && existing!.externalAccountId === accountId ? { noticeTarget: target } : {};
}

/**
 * A gateway keeps the list of apps that existed when it was made. Connecting an app
 * for the first time adds it, so newer apps work for older accounts. Actions still
 * follow the account's rules, and client tokens keep their own app lists.
 */
async function allowOnGateway(ctx: ApiContext, userId: string, provider: ProviderId, existing: unknown) {
  if (existing) return;
  const endpoints = await ctx.db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId, userId));
  for (const endpoint of endpoints) {
    if (!endpoint.allowedProviders.length || endpoint.allowedProviders.includes(provider)) continue;
    await ctx.db.update(mcpEndpoints).set({ allowedProviders: [...endpoint.allowedProviders, provider] }).where(eq(mcpEndpoints.id, endpoint.id));
  }
}

export async function registerIntegrationRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);

  app.get('/api/integrations', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const [rows, successLogs] = await Promise.all([
      ctx.db
        .select({ id: providerConnections.id, provider: providerConnections.provider, status: providerConnections.status, authMethod: providerConnections.authMethod, externalAccountId: providerConnections.externalAccountId, externalAccountName: providerConnections.externalAccountName, externalAccountEmail: providerConnections.externalAccountEmail, scopes: providerConnections.scopes, tokenExpiresAt: providerConnections.tokenExpiresAt, lastHealthCheckAt: providerConnections.lastHealthCheckAt, lastErrorCode: providerConnections.lastErrorCode, lastErrorMessage: providerConnections.lastErrorMessage, updatedAt: providerConnections.updatedAt })
        .from(providerConnections)
        .where(eq(providerConnections.userId, auth.user.id)),
      ctx.db
        .select({
          id: executionLogs.id,
          provider: executionLogs.provider,
          toolName: executionLogs.toolName,
          actionType: executionLogs.actionType,
          durationMs: executionLogs.durationMs,
          createdAt: executionLogs.createdAt,
        })
        .from(executionLogs)
        .where(and(eq(executionLogs.userId, auth.user.id), eq(executionLogs.status, 'success')))
        .orderBy(desc(executionLogs.createdAt))
        .limit(500),
    ]);

    const byProvider = new Map(rows.map((r) => [r.provider, r]));
    const lastSuccessByProvider = new Map<
      string,
      { id: string; toolName: string; actionType: string; durationMs: number; createdAt: string }
    >();
    const successCountByProvider = new Map<string, number>();
    for (const log of successLogs) {
      successCountByProvider.set(log.provider, (successCountByProvider.get(log.provider) ?? 0) + 1);
      if (!lastSuccessByProvider.has(log.provider)) {
        lastSuccessByProvider.set(log.provider, {
          id: log.id,
          toolName: log.toolName,
          actionType: log.actionType,
          durationMs: log.durationMs,
          createdAt: log.createdAt.toISOString(),
        });
      }
    }

    const integrations = ctx.registry.listProviders().map((adapter) => {
      const conn = byProvider.get(adapter.id);
      const oauthStatus = adapter.getOAuthConfigStatus(ctx.env);
      const tools = ctx.registry.listTools(adapter.id);
      const grantedScopes = conn?.scopes ?? [];
      const hasTokenMethod = oauthStatus.supportedAuthMethods.some(
        (m) => m.method === 'pat' || m.method === 'bot_token' || m.method === 'api_key'
      );

      const toolAvailability = tools.map((t) => {
        const scopeCheck =
          conn && conn.status === 'connected'
            ? hasRequiredScopes(t, grantedScopes)
            : { ok: false, missingScopes: t.requiredScopes };
        return {
          name: t.name,
          title: t.title,
          description: t.description,
          actionType: t.actionType,
          available: conn?.status === 'connected' && scopeCheck.ok,
          missingScopes: scopeCheck.missingScopes,
        };
      });

      const availableCount = toolAvailability.filter((t) => t.available).length;
      const requiredPermissions = Array.from(new Set(tools.flatMap((t) => t.requiredScopes)));
      const connStatus = conn?.status ?? 'disconnected';
      const availability =
        connStatus === 'connected'
          ? {
              status: 'connected' as const,
              usable: true,
              summary: `Connected (${availableCount} of ${tools.length} actions ready).`,
              missingEnvVars: [] as string[],
            }
          : connStatus !== 'disconnected'
            ? {
                status: 'needs_attention' as const,
                usable: false,
                summary: `Connection status is "${connStatus.replaceAll('_', ' ')}". Reconnect or test credentials.`,
                missingEnvVars: oauthStatus.missingEnvVars,
              }
            : oauthStatus.oauthConfigured || hasTokenMethod
              ? {
                  status: 'ready' as const,
                  usable: true,
                  summary:
                    oauthStatus.oauthConfigured && hasTokenMethod
                      ? 'Ready to connect via OAuth 2.0 or token.'
                      : oauthStatus.oauthConfigured
                        ? 'Ready to connect via OAuth 2.0.'
                        : 'Ready to connect with an official token or API key.',
                  missingEnvVars: oauthStatus.missingEnvVars,
                }
              : {
                  status: 'setup_required' as const,
                  usable: false,
                  summary: `OAuth environment variables missing: ${oauthStatus.missingEnvVars.join(', ')}.`,
                  missingEnvVars: oauthStatus.missingEnvVars,
                };

      return {
        provider: adapter.id,
        displayName: adapter.displayName,
        description: adapter.description,
        docsUrl: adapter.docsUrl,
        supportsWebhooks: adapter.supportsWebhooks,
        oauthConfig: oauthStatus,
        availability,
        requiredPermissions,
        lastSuccessfulExecution: lastSuccessByProvider.get(adapter.id) ?? null,
        successfulExecutionsCount: successCountByProvider.get(adapter.id) ?? 0,
        connection: conn
          ? {
              id: conn.id,
              status: conn.status,
              authMethod: conn.authMethod,
              externalAccountId: conn.externalAccountId,
              externalAccountName: conn.externalAccountName,
              externalAccountEmail: conn.externalAccountEmail,
              scopes: conn.scopes,
              tokenExpiresAt: conn.tokenExpiresAt,
              lastHealthCheckAt: conn.lastHealthCheckAt,
              lastErrorCode: conn.lastErrorCode,
              lastErrorMessage: conn.lastErrorMessage,
              updatedAt: conn.updatedAt,
            }
          : {
              id: null,
              status: 'disconnected',
              authMethod: null,
              externalAccountId: null,
              externalAccountName: null,
              externalAccountEmail: null,
              scopes: [],
              tokenExpiresAt: null,
              lastHealthCheckAt: null,
              lastErrorCode: null,
              lastErrorMessage: null,
              updatedAt: null,
            },
        toolsAvailableCount: availableCount,
        toolsTotalCount: tools.length,
        tools: toolAvailability,
      };
    });

    return reply.header('Cache-Control', 'private, no-store').send({ integrations });
  });

  app.post('/api/oauth/:provider/start', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    const providerParsed = providerParamSchema.safeParse(
      (request.params as { provider: string }).provider
    );
    if (!providerParsed.success) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Unknown integration provider.',
      });
    }

    const provider: ProviderId = providerParsed.data;
    const adapter = ctx.registry.getProvider(provider);
    if (!adapter || !adapter.buildAuthorizeUrl) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: `Provider "${provider}" does not support browser OAuth.`,
      });
    }

    const status = adapter.getOAuthConfigStatus(ctx.env);
    if (!status.oauthConfigured) {
      throw new AppError({
        code: 'CONFIG_ERROR',
        statusCode: 400,
        safeMessage: `OAuth is not configured for ${adapter.displayName}. Missing environment variable(s): ${status.missingEnvVars.join(', ')}. You can use a supported token/key method or configure OAuth credentials in .env.`,
        metadata: { missingEnvVars: status.missingEnvVars },
      });
    }

    const bodyParsed = startOAuthBodySchema.safeParse(request.body);
    if (!bodyParsed.success) throw new AppError({ code: 'VALIDATION_ERROR', statusCode:400, safeMessage:'Invalid OAuth scope options.' });
    const includeWrite = Boolean(bodyParsed.data?.includeWriteScopes);
    const extraScopes = bodyParsed.data?.extraScopes ?? [];
    const permitted = new Set([...status.defaultScopes, ...(includeWrite ? status.optionalWriteScopes : [])]);
    if (extraScopes.some(scope => !permitted.has(scope))) throw new AppError({ code:'FORBIDDEN_SCOPE',statusCode:403,safeMessage:'Requested scopes are not supported by the selected permission option.' });

    const requestedScopes = Array.from(
      new Set([
        ...status.defaultScopes,
        ...(includeWrite ? status.optionalWriteScopes : []),
        ...extraScopes,
      ])
    );

    const state = generateRandomToken('st_', 24);
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = computeCodeChallengeS256(codeVerifier);
    const encVerifier = encryptSecret(
      codeVerifier,
      buildOAuthStateAad(auth.user.id, provider),
      ctx.keyring
    );

    const redirectUri = `${ctx.getApiBaseUrl()}/api/oauth/${provider}/callback`;

    await ctx.db.insert(oauthStates).values({
      userId: auth.user.id,
      provider,
      stateHash: hashToken(state),
      codeVerifierEncrypted: encVerifier.ciphertext,
      requestedScopes,
      redirectPath: '/integrations',
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });

    const authorizeUrl = adapter.buildAuthorizeUrl(
      {
        state,
        codeChallenge,
        redirectUri,
        scopes: requestedScopes,
      },
      ctx.env
    );

    return reply.send({ authorizeUrl, requestedScopes });
  });

  app.get('/api/oauth/:provider/callback', async (request, reply) => {
    const providerParsed = providerParamSchema.safeParse(
      (request.params as { provider: string }).provider
    );
    const appBase = ctx.getAppBaseUrl();
    if (!providerParsed.success) {
      return reply.redirect(`${appBase}/integrations?error=unknown_provider`);
    }

    const provider = providerParsed.data;
    const query = request.query as Record<string, string | undefined>;
    if (query.error) {
      return reply.redirect(
        `${appBase}/integrations?provider=${provider}&error=${encodeURIComponent(query.error_description || query.error)}`
      );
    }

    if (!query.code || !query.state) {
      return reply.redirect(`${appBase}/integrations?provider=${provider}&error=missing_code_or_state`);
    }

    const now = new Date();
    const stateHash = hashToken(query.state);
    const [stateRow] = await ctx.db
      .select()
      .from(oauthStates)
      .where(
        and(
          eq(oauthStates.stateHash, stateHash),
          eq(oauthStates.provider, provider),
          isNull(oauthStates.consumedAt),
          gt(oauthStates.expiresAt, now)
        )
      )
      .limit(1);

    if (!stateRow) {
      return reply.redirect(`${appBase}/integrations?provider=${provider}&error=invalid_or_expired_state`);
    }

    // Atomically mark state consumed to prevent replay
    const consumed = await ctx.db
      .update(oauthStates)
      .set({ consumedAt: now })
      .where(and(eq(oauthStates.id, stateRow.id), isNull(oauthStates.consumedAt)))
      .returning({ id: oauthStates.id });

    if (consumed.length === 0) {
      return reply.redirect(`${appBase}/integrations?provider=${provider}&error=state_already_consumed`);
    }

    const adapter = ctx.registry.getProvider(provider);
    if (!adapter || !adapter.exchangeCode) {
      return reply.redirect(`${appBase}/integrations?provider=${provider}&error=unsupported_provider`);
    }

    try {
      const codeVerifier = decryptSecret(
        stateRow.codeVerifierEncrypted,
        buildOAuthStateAad(stateRow.userId, provider),
        ctx.keyring
      );
      const redirectUri = `${ctx.getApiBaseUrl()}/api/oauth/${provider}/callback`;
      const tokenSet = await adapter.exchangeCode(
        {
          code: query.code,
          codeVerifier,
          redirectUri,
        },
        ctx.fetchImpl,
        ctx.env
      );

      const authMethod =
        provider === 'github' && ctx.env.GITHUB_APP_SLUG ? 'github_app' : 'oauth2';

      const profile = await adapter.validateCredentials(
        {
          accessToken: tokenSet.accessToken,
          refreshToken: tokenSet.refreshToken,
          tokenExpiresAt: tokenSet.expiresAt ?? null,
          authMethod,
          scopes: tokenSet.scopes.length > 0 ? tokenSet.scopes : stateRow.requestedScopes,
          metadata: tokenSet.metadata ?? {},
        },
        ctx.fetchImpl,
        ctx.env
      );

      const aad = buildConnectionAad(stateRow.userId, provider);
      const encAccess = encryptSecret(tokenSet.accessToken, aad, ctx.keyring);
      const encRefresh = tokenSet.refreshToken
        ? encryptSecret(tokenSet.refreshToken, aad, ctx.keyring)
        : null;

      const finalScopes =
        profile.scopes && profile.scopes.length > 0
          ? profile.scopes
          : tokenSet.scopes.length > 0
            ? tokenSet.scopes
            : stateRow.requestedScopes;

      const existing = await savedConnection(ctx, stateRow.userId, provider);
      await allowOnGateway(ctx, stateRow.userId, provider, existing);
      const metadata = { ...(tokenSet.metadata ?? {}), ...(profile.metadata ?? {}), ...keptSettings(existing, profile.externalAccountId) };
      await ctx.db
        .insert(providerConnections)
        .values({
          userId: stateRow.userId,
          provider,
          authMethod,
          status: 'connected',
          externalAccountId: profile.externalAccountId,
          externalAccountName: profile.externalAccountName,
          externalAccountEmail: profile.externalAccountEmail ?? null,
          scopes: finalScopes,
          encryptedAccessToken: encAccess.ciphertext,
          encryptedRefreshToken: encRefresh?.ciphertext ?? null,
          encryptionKeyVersion: encAccess.keyVersion,
          tokenExpiresAt: tokenSet.expiresAt ?? null,
          metadata,
          lastHealthCheckAt: now,
          lastErrorCode: null,
          lastErrorMessage: null,
        })
        .onConflictDoUpdate({
          target: [providerConnections.userId, providerConnections.provider],
          set: {
            authMethod,
            status: 'connected',
            externalAccountId: profile.externalAccountId,
            externalAccountName: profile.externalAccountName,
            externalAccountEmail: profile.externalAccountEmail ?? null,
            scopes: finalScopes,
            encryptedAccessToken: encAccess.ciphertext,
            encryptedRefreshToken: encRefresh?.ciphertext ?? null,
            encryptionKeyVersion: encAccess.keyVersion,
            tokenExpiresAt: tokenSet.expiresAt ?? null,
            metadata,
            lastHealthCheckAt: now,
            lastErrorCode: null,
            lastErrorMessage: null,
            updatedAt: now,
          },
        });

      return reply.redirect(`${appBase}/integrations?connected=${provider}`);
    } catch (err) {
      const msg = err instanceof AppError ? err.safeMessage : 'OAuth connection failed.';
      return reply.redirect(
        `${appBase}/integrations?provider=${provider}&error=${encodeURIComponent(msg)}`
      );
    }
  });

  app.post('/api/integrations/:provider/connect-token', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    const providerParsed = providerParamSchema.safeParse(
      (request.params as { provider: string }).provider
    );
    if (!providerParsed.success) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Unknown integration provider.',
      });
    }
    const provider = providerParsed.data;
    const adapter = ctx.registry.getProvider(provider)!;

    const parsed = connectTokenSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Valid authMethod and token are required.',
      });
    }

    const supported = adapter
      .getOAuthConfigStatus(ctx.env)
      .supportedAuthMethods.map((m) => m.method);
    if (!supported.includes(parsed.data.authMethod)) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: `${adapter.displayName} does not support "${parsed.data.authMethod}".`,
      });
    }

    const profile = await adapter.validateCredentials(
      {
        accessToken: parsed.data.token,
        authMethod: parsed.data.authMethod,
        scopes: parsed.data.scopes ?? [],
        metadata: {},
      },
      ctx.fetchImpl,
      ctx.env
    );

    const now = new Date();
    const aad = buildConnectionAad(auth.user.id, provider);
    const encAccess = encryptSecret(parsed.data.token, aad, ctx.keyring);
    const finalScopes =
      profile.scopes && profile.scopes.length > 0
        ? profile.scopes
        : parsed.data.scopes ?? [];

    const existing = await savedConnection(ctx, auth.user.id, provider);
    await allowOnGateway(ctx, auth.user.id, provider, existing);
    const metadata = { ...(profile.metadata ?? {}), ...keptSettings(existing, profile.externalAccountId) };
    const [saved] = await ctx.db
      .insert(providerConnections)
      .values({
        userId: auth.user.id,
        provider,
        authMethod: parsed.data.authMethod,
        status: 'connected',
        externalAccountId: profile.externalAccountId,
        externalAccountName: profile.externalAccountName,
        externalAccountEmail: profile.externalAccountEmail ?? null,
        scopes: finalScopes,
        encryptedAccessToken: encAccess.ciphertext,
        encryptedRefreshToken: null,
        encryptionKeyVersion: encAccess.keyVersion,
        tokenExpiresAt: null,
        metadata,
        lastHealthCheckAt: now,
        lastErrorCode: null,
        lastErrorMessage: null,
      })
      .onConflictDoUpdate({
        target: [providerConnections.userId, providerConnections.provider],
        set: {
          authMethod: parsed.data.authMethod,
          status: 'connected',
          externalAccountId: profile.externalAccountId,
          externalAccountName: profile.externalAccountName,
          externalAccountEmail: profile.externalAccountEmail ?? null,
          scopes: finalScopes,
          encryptedAccessToken: encAccess.ciphertext,
          encryptedRefreshToken: null,
          encryptionKeyVersion: encAccess.keyVersion,
          tokenExpiresAt: null,
          metadata,
          lastHealthCheckAt: now,
          lastErrorCode: null,
          lastErrorMessage: null,
          updatedAt: now,
        },
      })
      .returning({
        id: providerConnections.id,
        provider: providerConnections.provider,
        authMethod: providerConnections.authMethod,
        status: providerConnections.status,
        externalAccountId: providerConnections.externalAccountId,
        externalAccountName: providerConnections.externalAccountName,
        scopes: providerConnections.scopes,
        lastHealthCheckAt: providerConnections.lastHealthCheckAt,
      });

    return reply.send({ ok: true, connection: saved });
  });

  app.post('/api/integrations/:provider/health', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    const providerParsed = providerParamSchema.safeParse(
      (request.params as { provider: string }).provider
    );
    if (!providerParsed.success) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Unknown integration provider.',
      });
    }

    const provider = providerParsed.data;
    const adapter = ctx.registry.getProvider(provider)!;

    const [conn] = await ctx.db
      .select()
      .from(providerConnections)
      .where(
        and(
          eq(providerConnections.userId, auth.user.id),
          eq(providerConnections.provider, provider)
        )
      )
      .limit(1);

    if (!conn || conn.status === 'disconnected') {
      throw new AppError({
        code: 'CONNECTION_NOT_READY',
        statusCode: 400,
        safeMessage: `${adapter.displayName} is not connected.`,
      });
    }

    let health;
    try {
      const creds = await ctx.tokenManager.getValidCredentials(ctx.db, adapter, conn);
      health = await adapter.checkHealth(creds, ctx.fetchImpl, ctx.env);
    } catch (err) {
      health = {
        healthy: false,
        checkedAt: new Date(),
        latencyMs: 0,
        errorCode: err instanceof AppError ? err.code : 'HEALTH_CHECK_FAILED',
        message: err instanceof AppError ? err.safeMessage : 'Health check failed.',
      };
    }

    await ctx.db
      .update(providerConnections)
      .set({
        status: health.healthy ? 'connected' : conn.status === 'connected' ? 'error' : conn.status,
        lastHealthCheckAt: health.checkedAt,
        lastErrorCode: health.healthy ? null : (health.errorCode ?? 'HEALTH_CHECK_FAILED'),
        lastErrorMessage: health.healthy ? null : health.message,
        updatedAt: new Date(),
      })
      .where(eq(providerConnections.id, conn.id));

    return reply.send({ health });
  });

  app.delete('/api/integrations/:provider', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    const providerParsed = providerParamSchema.safeParse(
      (request.params as { provider: string }).provider
    );
    if (!providerParsed.success) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Unknown integration provider.',
      });
    }
    const provider = providerParsed.data;
    const adapter = ctx.registry.getProvider(provider)!;

    const [conn] = await ctx.db
      .select()
      .from(providerConnections)
      .where(
        and(
          eq(providerConnections.userId, auth.user.id),
          eq(providerConnections.provider, provider)
        )
      )
      .limit(1);

    if (conn) {
      if (adapter.revokeToken && conn.encryptedAccessToken) {
        try {
          const decrypted = ctx.tokenManager.decryptConnection(conn);
          await adapter.revokeToken(decrypted, ctx.fetchImpl, ctx.env);
        } catch {
          // Best effort upstream revocation
        }
      }
      await ctx.db.delete(providerConnections).where(eq(providerConnections.id, conn.id));
    }

    return reply.send({ ok: true, provider, status: 'disconnected' });
  });
}
