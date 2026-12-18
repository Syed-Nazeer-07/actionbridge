import { and, eq, gt, isNull } from 'drizzle-orm';
import type { AuthInfo,OAuthMetadata,OAuthProtectedResourceMetadata } from '@modelcontextprotocol/server';
import {
  mcpAccessTokens,
  mcpEndpoints,
  mcpOauthClients,
  mcpOauthCodes,
  type AppDatabase,
} from '@actionbridge/db';
import {
  AppError,
  generateRandomToken,
  hashToken,
  verifyCodeChallengeS256,
  type ProviderId,
} from '@actionbridge/shared';

export const MCP_SUPPORTED_SCOPES = ['mcp:read', 'mcp:write', 'mcp:tools'] as const;

export interface McpTokenPrincipal {
  tokenId: string;
  userId: string;
  endpointId: string;
  clientId: string;
  scopes: string[];
  allowedProviders: ProviderId[];
  allowedTools: string[] | null;
  issuer: string;
  audience: string;
}

export function normalizeResourceUri(raw: string): string {
  const u = new URL(raw);
  u.hash = '';
  const pathname = u.pathname.length > 1 && u.pathname.endsWith('/') ? u.pathname.slice(0, -1) : u.pathname;
  return `${u.origin}${pathname}`;
}

export function buildProtectedResourceMetadata(
  apiBaseUrl: string,
  endpointSlug?: string
): OAuthProtectedResourceMetadata {
  const base = apiBaseUrl.replace(/\/$/, '');
  const resource = endpointSlug ? `${base}/mcp/${endpointSlug}` : `${base}/mcp`;
  return {
    resource,
    authorization_servers: [base],
    scopes_supported: [...MCP_SUPPORTED_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'ActionBridge Universal MCP Gateway',
  };
}

export function buildAuthorizationServerMetadata(apiBaseUrl: string): OAuthMetadata {
  const base = apiBaseUrl.replace(/\/$/, '');
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    scopes_supported: [...MCP_SUPPORTED_SCOPES],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  };
}

export function isValidRedirectUri(uri: string): boolean {
  try {
    if (typeof uri !== 'string' || uri.length > 2048 || /[\u0000-\u0020\u007f]/.test(uri)) return false;
    const parsed = new URL(uri);
    if (parsed.username || parsed.password || uri.includes('#')) return false;
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '[::1]')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function validateMcpScopes(scope: string, registered?: string[]): string[] {
  if (typeof scope !== 'string' || scope.length > 256) throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid MCP scopes.'});
  const scopes = [...new Set(scope.trim().split(/\s+/).filter(Boolean))];
  if (!scopes.length || scopes.some(s => !MCP_SUPPORTED_SCOPES.some(allowed => allowed === s) || (registered && !registered.includes(s)))) {
    throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Requested MCP scopes are not registered or supported.'});
  }
  return scopes;
}

export async function validateRegisteredMcpClient(db: AppDatabase, clientId: string, redirectUri: string, scope: string, challenge: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || !isValidRedirectUri(redirectUri)) {
    throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid redirect URI or S256 PKCE challenge.'});
  }
  const [client] = await db.select().from(mcpOauthClients).where(eq(mcpOauthClients.clientId,clientId)).limit(1);
  if (!client || client.clientSecretHash || !client.grantTypes.includes('authorization_code') || !client.redirectUris.includes(redirectUri)) {
    throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Client is not registered for this redirect URI and authorization flow.'});
  }
  return { client, scopes: validateMcpScopes(scope,client.scopes) };
}

export async function registerDynamicOAuthClient(
  db: AppDatabase,
  input: {
    client_name?: string;
    redirect_uris: string[];
    grant_types?: string[];
    scope?: string;
  }
) {
  if (!Array.isArray(input.redirect_uris) || input.redirect_uris.length === 0 || input.redirect_uris.length > 10) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      safeMessage: 'redirect_uris must be a non-empty array.',
    });
  }

  for (const uri of input.redirect_uris) {
    if (!isValidRedirectUri(uri)) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Invalid redirect URI. Use HTTPS or loopback HTTP without credentials or fragments.',
      });
    }
  }

  const clientId = generateRandomToken('ab_client_', 16);
  const clientName = input.client_name?.trim() || 'MCP OAuth Client';
  const scopes = validateMcpScopes(input.scope ?? 'mcp:tools');
  if (input.grant_types && (input.grant_types.length !== 1 || input.grant_types[0] !== 'authorization_code')) {
    throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Only authorization_code registration is supported.'});
  }

  await db.insert(mcpOauthClients).values({
    clientId,
    clientSecretHash: null,
    clientName,
    redirectUris: input.redirect_uris,
    grantTypes: input.grant_types?.length ? input.grant_types : ['authorization_code'],
    scopes,
  });

  return {
    client_id: clientId,
    client_name: clientName,
    redirect_uris: input.redirect_uris,
    grant_types: input.grant_types?.length ? input.grant_types : ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: scopes.join(' '),
  };
}

export async function issueMcpAuthorizationCode(
  db: AppDatabase,
  params: {
    clientId: string;
    userId: string;
    endpointId: string;
    redirectUri: string;
    codeChallenge: string;
    codeChallengeMethod: string;
    resource: string;
    scopes: string[];
  }
): Promise<string> {
  if (params.codeChallengeMethod !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge)) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      safeMessage: 'PKCE code_challenge with code_challenge_method=S256 is required.',
    });
  }

  await validateRegisteredMcpClient(db,params.clientId,params.redirectUri,params.scopes.join(' '),params.codeChallenge);
  const code = generateRandomToken('ab_code_', 24);
  await db.insert(mcpOauthCodes).values({
    codeHash: hashToken(code),
    clientId: params.clientId,
    userId: params.userId,
    endpointId: params.endpointId,
    redirectUri: params.redirectUri,
    codeChallenge: params.codeChallenge,
    codeChallengeMethod: 'S256',
    resource: normalizeResourceUri(params.resource),
    scopes: params.scopes.length > 0 ? params.scopes : ['mcp:tools'],
    expiresAt: new Date(Date.now() + 5 * 60_000),
  });

  return code;
}

export async function exchangeMcpAuthorizationCode(
  db: AppDatabase,
  params: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
    resource?: string;
    apiBaseUrl: string;
    tokenTtlHours?: number;
  }
) {
  const codeHash = hashToken(params.code);
  const now = new Date();

  const [record] = await db
    .select()
    .from(mcpOauthCodes)
    .where(and(eq(mcpOauthCodes.codeHash, codeHash), isNull(mcpOauthCodes.consumedAt)))
    .limit(1);

  if (!record || record.expiresAt <= now) {
    throw new AppError({
      code: 'UNAUTHORIZED',
      statusCode: 400,
      safeMessage: 'Invalid or expired authorization code.',
    });
  }

  if (record.clientId !== params.clientId || record.redirectUri !== params.redirectUri) {
    throw new AppError({
      code: 'UNAUTHORIZED',
      statusCode: 400,
      safeMessage: 'Authorization code client_id or redirect_uri mismatch.',
    });
  }

  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(params.codeVerifier) || !verifyCodeChallengeS256(params.codeVerifier, record.codeChallenge)) {
    throw new AppError({
      code: 'UNAUTHORIZED',
      statusCode: 400,
      safeMessage: 'PKCE code_verifier verification failed.',
    });
  }

  await validateRegisteredMcpClient(db, record.clientId, record.redirectUri, record.scopes.join(' '), record.codeChallenge);
  const expectedAudience = normalizeResourceUri(params.resource ?? record.resource);
  if (expectedAudience !== normalizeResourceUri(record.resource)) {
    throw new AppError({
      code: 'UNAUTHORIZED',
      statusCode: 400,
      safeMessage: 'RFC 8707 resource mismatch.',
    });
  }

  const resourceUrl = new URL(record.resource);
  const issuer = new URL(params.apiBaseUrl).origin;
  if (resourceUrl.origin !== issuer || resourceUrl.username || resourceUrl.password || record.resource.includes('?') || record.resource.includes('#')) {
    throw new AppError({code:'UNAUTHORIZED',statusCode:400,safeMessage:'Authorization code resource does not belong to this issuer.'});
  }

  // Bind the token to an enabled endpoint still owned by the consenting user.
  const [endpoint] = await db.select().from(mcpEndpoints).where(and(
    eq(mcpEndpoints.id,record.endpointId),eq(mcpEndpoints.userId,record.userId),eq(mcpEndpoints.enabled,true),
  )).limit(1);
  if (!endpoint || (resourceUrl.pathname !== '/mcp' && resourceUrl.pathname !== '/mcp/'+endpoint.slug)) {
    throw new AppError({code:'UNAUTHORIZED',statusCode:400,safeMessage:'Authorization code endpoint is unavailable.'});
  }

  const consumed = await db.update(mcpOauthCodes).set({consumedAt:now}).where(and(
    eq(mcpOauthCodes.id,record.id),isNull(mcpOauthCodes.consumedAt),gt(mcpOauthCodes.expiresAt,now),
  )).returning({id:mcpOauthCodes.id});
  if (!consumed.length) {
    throw new AppError({code:'UNAUTHORIZED',statusCode:400,safeMessage:'Authorization code has already been consumed.'});
  }

  const ttlHours = params.tokenTtlHours ?? 24;
  const expiresAt = new Date(Date.now() + ttlHours * 3600_000);
  const rawToken = generateRandomToken('ab_mcp_', 32);
  await db.insert(mcpAccessTokens).values({
    userId: record.userId,
    endpointId: record.endpointId,
    clientId: record.clientId,
    name: `OAuth Client (${record.clientId.slice(0, 16)})`,
    tokenPrefix: rawToken.slice(0, 14),
    tokenHash: hashToken(rawToken),
    issuer,
    audience: expectedAudience,
    scopes: record.scopes,
    allowedProviders: endpoint?.allowedProviders ?? [],
    expiresAt,
  });

  return {
    access_token: rawToken,
    token_type: 'Bearer',
    expires_in: ttlHours * 3600,
    scope: record.scopes.join(' '),
    resource: expectedAudience,
  };
}

export async function mintPersonalMcpToken(
  db: AppDatabase,
  params: {
    userId: string;
    endpointId: string;
    name: string;
    scopes?: string[];
    allowedProviders?: ProviderId[];
    allowedTools?: string[] | null;
    maxCallsPerMinute?: number | null;
    expiresInDays?: number;
    apiBaseUrl: string;
    endpointSlug?: string;
  }
) {
  const rawToken = generateRandomToken('ab_mcp_', 32);
  const issuer = params.apiBaseUrl.replace(/\/$/, '');
  const audience = params.endpointSlug ? `${issuer}/mcp/${params.endpointSlug}` : `${issuer}/mcp`;
  const expiresAt = params.expiresInDays
    ? new Date(Date.now() + params.expiresInDays * 24 * 3600_000)
    : new Date(Date.now() + 90 * 24 * 3600_000);

  const [created] = await db
    .insert(mcpAccessTokens)
    .values({
      userId: params.userId,
      endpointId: params.endpointId,
      clientId: 'personal-access-token',
      name: params.name,
      tokenPrefix: rawToken.slice(0, 14),
      tokenHash: hashToken(rawToken),
      issuer,
      audience: normalizeResourceUri(audience),
      scopes: params.scopes?.length ? params.scopes : ['mcp:tools'],
      allowedProviders: params.allowedProviders ?? [],
      allowedTools: params.allowedTools ?? null,
      maxCallsPerMinute: params.maxCallsPerMinute ?? null,
      expiresAt,
    })
    .returning();

  return {
    tokenRecord: created!,
    rawToken,
  };
}

// Keep the SDK's error identity for protocol consumers, but do not load its
// transport graph merely to serve a dashboard, discovery or health request.
async function invalidMcpToken(message:string):Promise<never>{
  const {OAuthError,OAuthErrorCode}=await import('@modelcontextprotocol/server');
  throw new OAuthError(OAuthErrorCode.InvalidToken,message);
}

export async function verifyMcpBearerToken(
  db: AppDatabase,
  rawToken: string,
  expectedIssuer: string,
  expectedAudienceUrls: string[]
): Promise<{ authInfo: AuthInfo; principal: McpTokenPrincipal }> {
  const tokenHash = hashToken(rawToken);
  const [row] = await db
    .select()
    .from(mcpAccessTokens)
    .where(eq(mcpAccessTokens.tokenHash, tokenHash))
    .limit(1);

  if (!row || row.revokedAt) {
    return invalidMcpToken('MCP access token is invalid or revoked.');
  }

  const now = new Date();
  if (row.expiresAt && row.expiresAt <= now) {
    return invalidMcpToken('MCP access token has expired.');
  }

  const normalizedExpectedIssuer = expectedIssuer.replace(/\/$/, '');
  if (row.issuer.replace(/\/$/, '') !== normalizedExpectedIssuer) {
    return invalidMcpToken('MCP token issuer mismatch.');
  }

  const tokenAudience = normalizeResourceUri(row.audience);
  const normalizedAllowed = expectedAudienceUrls.map((u) => normalizeResourceUri(u));
  if (!normalizedAllowed.includes(tokenAudience)) {
    return invalidMcpToken(`MCP token audience "${tokenAudience}" does not match target resource.`);
  }

  await db
    .update(mcpAccessTokens)
    .set({ lastUsedAt: now })
    .where(eq(mcpAccessTokens.id, row.id))
    .catch(() => undefined);

  const principal: McpTokenPrincipal = {
    tokenId: row.id,
    userId: row.userId,
    endpointId: row.endpointId,
    clientId: row.clientId ?? 'personal-access-token',
    scopes: row.scopes ?? ['mcp:tools'],
    allowedProviders: row.allowedProviders ?? [],
    allowedTools: row.allowedTools,
    issuer: row.issuer,
    audience: tokenAudience,
  };

  const authInfo: AuthInfo = {
    token: rawToken,
    clientId: principal.clientId,
    scopes: principal.scopes,
    expiresAt: row.expiresAt ? Math.floor(row.expiresAt.getTime() / 1000) : undefined,
    resource: new URL(tokenAudience),
    extra: {
      principal,
    },
  };

  return { authInfo, principal };
}
