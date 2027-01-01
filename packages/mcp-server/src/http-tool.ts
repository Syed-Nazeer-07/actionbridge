import { and, eq, like } from 'drizzle-orm';
import { z } from 'zod';
import { buildConnectionAad, providerConnections, type AppDatabase } from '@actionbridge/db';
import type { ProviderAdapter, ToolDefinition } from '@actionbridge/providers';
import {
  AppError,
  decryptSecret,
  encryptSecret,
  hashToken,
  HTTP_STEP_METHODS,
  safeRemoteFetch,
  type HttpStepMethod,
  type KeyringConfig,
} from '@actionbridge/shared';
import type { RemoteFetch } from './custom-servers.js';

// The HTTP step of an automation runs as a tool, so write consent, replay protection,
// redaction and history are the same as for app actions. Only automations can reach it.
//
// An API key is saved per host, encrypted like any connection, and is never sent
// anywhere but that host.

const MAX_KEYS = 20;
const MAX_RESPONSE_BYTES = 256_000;

export const httpToolName = (method: HttpStepMethod) => `http_${method.toLowerCase()}`;

const keyProvider = (host: string) => `http-key-${hashToken(host).slice(0, 24)}`;
type KeyMetadata = { kind: 'http_key'; host: string; header: string };

export interface HttpKey {
  host: string;
  header: string;
  updatedAt: Date;
}

export async function listHttpKeys(db: AppDatabase, userId: string): Promise<HttpKey[]> {
  const rows = await db.select().from(providerConnections)
    .where(and(eq(providerConnections.userId, userId), like(providerConnections.provider, 'http-key-%')));
  return rows.map((row) => {
    const { host, header } = row.metadata as unknown as KeyMetadata;
    return { host, header, updatedAt: row.updatedAt };
  });
}

/** Changes whenever the key for this address is saved again; null when there is none. */
export async function savedKeyFingerprint(db: AppDatabase, userId: string, url: string): Promise<string | null> {
  const [row] = await db.select({ token: providerConnections.encryptedAccessToken }).from(providerConnections)
    .where(and(eq(providerConnections.userId, userId), eq(providerConnections.provider, keyProvider(new URL(url).host) as `mcp-${string}`)))
    .limit(1);
  return row?.token ? hashToken(row.token) : null;
}

export async function saveHttpKey(
  db: AppDatabase,
  keyring: KeyringConfig,
  userId: string,
  key: { host: string; header: string; value: string }
): Promise<void> {
  const provider = keyProvider(key.host) as `mcp-${string}`;
  const existing = await listHttpKeys(db, userId);
  if (existing.length >= MAX_KEYS && !existing.some((saved) => saved.host === key.host)) {
    throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: `You can save keys for at most ${MAX_KEYS} hosts.` });
  }
  const secret = encryptSecret(key.value, buildConnectionAad(userId, provider), keyring);
  const row = {
    userId,
    provider,
    authMethod: 'api_key' as const,
    status: 'connected' as const,
    externalAccountName: key.host,
    encryptedAccessToken: secret.ciphertext,
    encryptionKeyVersion: secret.keyVersion,
    metadata: { kind: 'http_key', host: key.host, header: key.header },
    updatedAt: new Date(),
  };
  await db.insert(providerConnections).values(row)
    .onConflictDoUpdate({ target: [providerConnections.userId, providerConnections.provider], set: row });
}

export async function removeHttpKey(db: AppDatabase, userId: string, host: string): Promise<boolean> {
  const removed = await db.delete(providerConnections)
    .where(and(eq(providerConnections.userId, userId), eq(providerConnections.provider, keyProvider(host) as `mcp-${string}`)))
    .returning({ id: providerConnections.id });
  return removed.length > 0;
}

const inputSchema = z.object({
  url: z.string().url().max(4000),
  body: z.unknown().optional(),
  useKey: z.boolean().optional(),
}).strict();

export function createHttpAdapter(db: AppDatabase, keyring: KeyringConfig, remoteFetch?: RemoteFetch): ProviderAdapter {
  const send: RemoteFetch = remoteFetch
    ?? ((input, init) => safeRemoteFetch(input as string | URL, init, { maxBytes: MAX_RESPONSE_BYTES }));

  const tool = (method: HttpStepMethod): ToolDefinition<typeof inputSchema> => ({
    name: httpToolName(method),
    title: `HTTP ${method}`,
    description: `Call an HTTPS API with ${method}.`,
    provider: 'http',
    actionType: method === 'GET' ? 'read' : 'write',
    requiredScopes: [],
    requiresApprovalByDefault: method !== 'GET',
    idempotent: method === 'GET',
    inputSchema,
    summarizeAction: (input) => `${method} ${input.url}`,
    execute: async (input, context) => {
      const url = new URL(input.url);
      const headers: Record<string, string> = {
        accept: 'application/json, text/plain;q=0.9, */*;q=0.1',
        'user-agent': 'ActionBridge',
      };
      let body: string | undefined;
      if (method !== 'GET' && input.body !== undefined) {
        body = typeof input.body === 'string' ? input.body : JSON.stringify(input.body);
        headers['content-type'] = typeof input.body === 'string' ? 'text/plain; charset=utf-8' : 'application/json';
      }

      let secret: string | undefined;
      if (input.useKey) {
        const [row] = await db.select().from(providerConnections).where(and(
          eq(providerConnections.userId, context.userId),
          eq(providerConnections.provider, keyProvider(url.host) as `mcp-${string}`),
        )).limit(1);
        if (!row?.encryptedAccessToken) {
          throw new AppError({ code: 'CONNECTION_NOT_READY', statusCode: 400, safeMessage: `No saved key for ${url.host}. Add one in the automation step.` });
        }
        if (context.approvedKey !== undefined && hashToken(row.encryptedAccessToken) !== context.approvedKey) {
          throw new AppError({ code: 'APPROVAL_INVALID', statusCode: 403, safeMessage: `The saved key for ${url.host} changed after approval.` });
        }
        secret = decryptSecret(row.encryptedAccessToken, buildConnectionAad(context.userId, row.provider), keyring);
        headers[(row.metadata as unknown as KeyMetadata).header.toLowerCase()] = secret;
      }

      const response = await send(url, { method, headers, body });
      let text = await response.text();
      // Some APIs echo the request. The key must not reach run history or later steps.
      if (secret) {
        for (const part of [secret, secret.replace(/^\S+\s+/, '')]) {
          if (part.length >= 4) text = text.split(part).join('[REDACTED]');
        }
      }
      if (!response.ok) {
        // 4xx means the API refused the call; only 429 and 5xx are worth trying again.
        const temporary = response.status === 429 || response.status >= 500;
        throw new AppError({
          code: 'UPSTREAM_ERROR',
          statusCode: response.status >= 500 ? 502 : 424,
          retryable: temporary,
          safeMessage: `${url.host} answered ${response.status}.`,
        });
      }
      let data: unknown = text;
      try { data = JSON.parse(text); } catch { /* Not JSON: keep the text. */ }
      return { status: response.status, body: data };
    },
  });

  const unsupported = () => Promise.reject(new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'HTTP steps have no account connection.' }));
  return {
    id: 'http',
    displayName: 'HTTP request',
    description: 'Calls to HTTPS APIs from automations.',
    docsUrl: '',
    supportsWebhooks: false,
    getOAuthConfigStatus: () => ({ oauthConfigured: false, missingEnvVars: [], supportedAuthMethods: [], defaultScopes: [], optionalWriteScopes: [] }),
    validateCredentials: unsupported,
    checkHealth: unsupported,
    getTools: () => HTTP_STEP_METHODS.map(tool),
  };
}
