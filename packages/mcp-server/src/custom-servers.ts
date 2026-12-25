import { randomBytes } from 'node:crypto';
import { and, eq, inArray, like } from 'drizzle-orm';
import { z } from 'zod';
import type { Client } from '@modelcontextprotocol/client';
import type { jsonSchemaValidator } from '@modelcontextprotocol/server';
import {
  actionApprovals,
  buildConnectionAad,
  mcpAccessTokens,
  mcpEndpoints,
  providerConnections,
  toolPolicies,
  type AppDatabase,
} from '@actionbridge/db';
import type { ProviderAdapter, ProviderRegistry, ToolDefinition } from '@actionbridge/providers';
import {
  AppError,
  encryptSecret,
  hashArguments,
  redactString,
  safeRemoteFetch,
  type ActionType,
  type CustomProviderId,
  type KeyringConfig,
} from '@actionbridge/shared';

// A remote MCP server is stored as one more row in provider_connections, so its
// token is encrypted, rotated and deleted with the account like any other.

const MAX_SERVERS = 10;
const MAX_TOOLS = 100;
const MAX_SCHEMA_CHARS = 20_000;

export interface CustomTool {
  name: string;
  remoteName: string;
  title: string;
  description: string;
  actionType: ActionType;
  inputSchema: Record<string, unknown>;
  fingerprint: string;
  changed?: boolean;
}

export interface CustomServerMetadata {
  kind: 'mcp';
  name: string;
  slug: string;
  url: string;
  tools: CustomTool[];
  syncedAt: string;
}

export type RemoteFetch = typeof fetch;
type ConnectionRow = typeof providerConnections.$inferSelect;

// Arguments and results are checked by the remote server. Compiling a schema we did
// not write would only add risk, so local validation accepts what it is given.
export const acceptAnySchema: jsonSchemaValidator = {
  getValidator: () => (input: unknown) => ({ valid: true, data: input as never, errorMessage: undefined }),
};

const defaultRemoteFetch: RemoteFetch = (input, init) => safeRemoteFetch(input as string | URL, init);

async function withRemote<T>(url: string, token: string, remoteFetch: RemoteFetch | undefined, run: (client: Client) => Promise<T>): Promise<T> {
  const send = remoteFetch ?? defaultRemoteFetch;
  let failure: AppError | undefined;
  // Loaded on first use: the SDK is kept out of API startup.
  const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    fetch: async (input, init) => {
      // No standing server-to-client stream: nothing here listens between calls.
      if ((init?.method ?? 'GET') === 'GET') return new Response(null, { status: 405 });
      try {
        const response = await send(input, init);
        if (response.status === 401 || response.status === 403) {
          failure = new AppError({ code: 'UPSTREAM_ERROR', statusCode: 424, safeMessage: 'The server rejected the token.' });
        }
        return response;
      } catch (error) {
        if (error instanceof AppError) failure = error;
        throw error;
      }
    },
  });
  const client = new Client({ name: 'actionbridge', version: '1.0.0' }, { jsonSchemaValidator: acceptAnySchema, listMaxPages: 5 });
  try {
    await client.connect(transport, { timeout: 20_000 });
    return await run(client);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw failure ?? new AppError({
      code: 'UPSTREAM_ERROR', statusCode: 502,
      safeMessage: 'Could not talk to the MCP server. Check the address and that it supports Streamable HTTP.',
      internalDetails: error instanceof Error ? error.message : String(error),
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}

type RemoteTool = Awaited<ReturnType<Client['listTools']>>['tools'][number];

function toolsFrom(slug: string, remote: RemoteTool[]): CustomTool[] {
  const taken = new Set<string>();
  const prefix = `mcp_${slug.replaceAll('-', '_')}__`;
  return remote.slice(0, MAX_TOOLS).map((tool) => {
    const clean = tool.name.replace(/[^A-Za-z0-9_-]/g, '_');
    let name = prefix + clean;
    if (name.length > 64 || clean !== tool.name || taken.has(name)) {
      name = `${name.slice(0, 57)}_${hashArguments(tool.name).slice(0, 6)}`;
    }
    taken.add(name);
    const schema = JSON.stringify(tool.inputSchema ?? {}).length <= MAX_SCHEMA_CHARS
      ? (tool.inputSchema as Record<string, unknown>)
      : { type: 'object' };
    const hints = tool.annotations;
    return {
      name,
      remoteName: tool.name,
      title: (tool.title ?? hints?.title ?? tool.name).slice(0, 80),
      description: (tool.description ?? '').slice(0, 1000),
      // The server's own claim. Anything it does not call read-only counts as a write.
      actionType: hints?.readOnlyHint === true ? 'read' : hints?.destructiveHint === true ? 'destructive' : 'write',
      inputSchema: schema,
      fingerprint: hashArguments({ name: tool.name, description: tool.description ?? null, inputSchema: tool.inputSchema ?? null, annotations: hints ?? null }),
    };
  });
}

async function customRows(db: AppDatabase, userId: string): Promise<ConnectionRow[]> {
  const rows = await db.select().from(providerConnections)
    .where(and(eq(providerConnections.userId, userId), like(providerConnections.provider, 'mcp-%')));
  return rows.filter((row) => (row.metadata as Partial<CustomServerMetadata>).kind === 'mcp');
}

const meta = (row: ConnectionRow) => row.metadata as unknown as CustomServerMetadata;

async function ownRow(db: AppDatabase, userId: string, id: string): Promise<ConnectionRow> {
  const row = (await customRows(db, userId)).find((candidate) => candidate.provider === id);
  if (!row) throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'MCP server not found.' });
  return row;
}

/** An approval was given for the tool as it was then, so it cannot carry over. */
async function dropApprovals(db: AppDatabase, userId: string, names: string[]): Promise<void> {
  if (!names.length) return;
  await db.update(actionApprovals).set({ status: 'denied', decidedAt: new Date() }).where(and(
    eq(actionApprovals.userId, userId), inArray(actionApprovals.toolName, names), inArray(actionApprovals.status, ['pending', 'approved']),
  ));
}

/** A token that was limited to some tools must not keep names that no longer exist. */
async function forgetTools(db: AppDatabase, userId: string, names: string[]): Promise<void> {
  if (!names.length) return;
  await dropApprovals(db, userId, names);
  await db.delete(toolPolicies).where(and(eq(toolPolicies.userId, userId), inArray(toolPolicies.toolName, names)));
  const tokens = await db.select().from(mcpAccessTokens).where(eq(mcpAccessTokens.userId, userId));
  for (const token of tokens) {
    if (!token.allowedTools?.some((name) => names.includes(name))) continue;
    await db.update(mcpAccessTokens).set({ allowedTools: token.allowedTools.filter((name) => !names.includes(name)) })
      .where(eq(mcpAccessTokens.id, token.id));
  }
}

/** Stores a fresh tool list. A tool whose definition changed is switched off until reviewed. */
async function applyTools(db: AppDatabase, row: ConnectionRow, discovered: CustomTool[]): Promise<{ changed: string[]; added: string[]; removed: string[] }> {
  const before = new Map(meta(row).tools.map((tool) => [tool.name, tool]));
  const changed: string[] = [];
  const added: string[] = [];
  const tools = discovered.map((tool) => {
    const old = before.get(tool.name);
    before.delete(tool.name);
    if (!old) { added.push(tool.name); return tool; }
    if (old.fingerprint !== tool.fingerprint) { changed.push(tool.name); return { ...tool, changed: true }; }
    return { ...tool, changed: old.changed };
  });
  const removed = [...before.keys()];
  if (changed.length) {
    await dropApprovals(db, row.userId, changed);
    await db.update(toolPolicies).set({ enabled: false, updatedAt: new Date() })
      .where(and(eq(toolPolicies.userId, row.userId), inArray(toolPolicies.toolName, changed)));
  }
  await forgetTools(db, row.userId, removed);
  await db.update(providerConnections).set({
    metadata: { ...meta(row), tools, syncedAt: new Date().toISOString() } as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  }).where(eq(providerConnections.id, row.id));
  return { changed, added, removed };
}

function toDefinition(db: AppDatabase, row: ConnectionRow, tool: CustomTool, remoteFetch?: RemoteFetch): ToolDefinition<any, any> {
  const server = meta(row);
  const provider = row.provider as CustomProviderId;
  return {
    name: tool.name,
    title: tool.title,
    description: `[From ${server.name}] ${tool.description}`,
    provider,
    actionType: tool.actionType,
    requiredScopes: [],
    requiresApprovalByDefault: tool.actionType !== 'read',
    idempotent: false,
    inputSchema: z.record(z.string(), z.unknown()),
    inputJsonSchema: tool.inputSchema,
    summarizeAction: () => `Call "${tool.title}" on ${server.name}`,
    execute: (args, context) => withRemote(server.url, context.credentials.accessToken, remoteFetch, async (client) => {
      // Compare with the live definition before every call, so a quiet change cannot run.
      const discovered = toolsFrom(server.slug, (await client.listTools()).tools);
      const live = discovered.find((candidate) => candidate.name === tool.name);
      if (!live || live.fingerprint !== tool.fingerprint) {
        await applyTools(db, row, discovered);
        throw new AppError({ code: 'FORBIDDEN', statusCode: 403, safeMessage: `"${tool.title}" changed on ${server.name} and was turned off. Review it in ActionBridge, then turn it on again.` });
      }
      const result = await client.callTool({ name: tool.remoteName, arguments: args as Record<string, unknown> }, { timeout: 25_000 });
      if (result.isError) {
        const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join(' ').trim();
        throw new AppError({ code: 'UPSTREAM_ERROR', statusCode: 422, safeMessage: redactString(`${server.name} reported an error: ${text || 'no details'}`).slice(0, 500) });
      }
      return result.structuredContent ?? { content: result.content };
    }),
  };
}

function toAdapter(db: AppDatabase, row: ConnectionRow, remoteFetch?: RemoteFetch): ProviderAdapter {
  const server = meta(row);
  return {
    id: row.provider as CustomProviderId,
    displayName: server.name,
    description: 'Remote MCP server',
    docsUrl: server.url,
    supportsWebhooks: false,
    getOAuthConfigStatus: () => ({ oauthConfigured: false, missingEnvVars: [], supportedAuthMethods: [], defaultScopes: [], optionalWriteScopes: [] }),
    validateCredentials: async () => ({ externalAccountId: server.url, externalAccountName: server.name }),
    checkHealth: async () => ({ healthy: true, checkedAt: new Date(), latencyMs: 0, message: 'Remote MCP server' }),
    getTools: () => server.tools.map((tool) => toDefinition(db, row, tool, remoteFetch)),
  };
}

/** Turning a tool back on counts as having reviewed its new definition. */
export async function markToolReviewed(db: AppDatabase, userId: string, toolName: string): Promise<void> {
  for (const row of await customRows(db, userId)) {
    const server = meta(row);
    if (!server.tools.some((tool) => tool.name === toolName && tool.changed)) continue;
    const tools = server.tools.map((tool) => (tool.name === toolName ? { ...tool, changed: false } : tool));
    await db.update(providerConnections).set({ metadata: { ...server, tools } as unknown as Record<string, unknown> })
      .where(eq(providerConnections.id, row.id));
  }
}

/** The built-in tools plus this account's own servers. */
export async function registryFor(db: AppDatabase, base: ProviderRegistry, userId: string, remoteFetch?: RemoteFetch): Promise<ProviderRegistry> {
  return base.extend((await customRows(db, userId)).map((row) => toAdapter(db, row, remoteFetch)));
}

async function activeTokens(db: AppDatabase, userId: string) {
  const rows = await db.select().from(mcpAccessTokens).where(eq(mcpAccessTokens.userId, userId));
  return rows.filter((token) => !token.revokedAt && (!token.expiresAt || token.expiresAt > new Date()));
}

export async function listCustomServers(db: AppDatabase, userId: string) {
  const [rows, tokens] = await Promise.all([customRows(db, userId), activeTokens(db, userId)]);
  return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map((row) => {
    const server = meta(row);
    return {
      id: row.provider,
      name: server.name,
      url: server.url,
      syncedAt: server.syncedAt,
      tools: server.tools.map((tool) => ({ name: tool.name, title: tool.title, description: tool.description, actionType: tool.actionType, changed: Boolean(tool.changed) })),
      // Tokens with no app list are unrestricted and can always reach it.
      clientIds: tokens.filter((token) => !token.allowedProviders.length || token.allowedProviders.includes(row.provider as CustomProviderId)).map((token) => token.id),
    };
  });
}

/** Sets which existing tokens may use a server. Tools still follow their own rules. */
export async function setCustomServerClients(db: AppDatabase, userId: string, id: string, tokenIds: string[]): Promise<void> {
  await ownRow(db, userId, id);
  const provider = id as CustomProviderId;
  const changes: Array<{ id: string; allowedProviders: typeof mcpAccessTokens.$inferSelect['allowedProviders'] }> = [];
  for (const token of await activeTokens(db, userId)) {
    if (!token.allowedProviders.length) continue;
    const has = token.allowedProviders.includes(provider);
    const wanted = tokenIds.includes(token.id);
    if (has === wanted) continue;
    const next = wanted ? [...token.allowedProviders, provider] : token.allowedProviders.filter((value) => value !== provider);
    // An empty list means "every app", so removing the last entry would widen access.
    if (!next.length) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: `"${token.name}" can only use this server. Revoke that token instead.` });
    changes.push({ id: token.id, allowedProviders: next });
  }
  for (const change of changes) {
    await db.update(mcpAccessTokens).set({ allowedProviders: change.allowedProviders }).where(eq(mcpAccessTokens.id, change.id));
  }
}

export async function addCustomServer(options: {
  db: AppDatabase; keyring: KeyringConfig; userId: string; name: string; url: string; token: string; tokenIds: string[]; remoteFetch?: RemoteFetch;
}): Promise<string> {
  const { db, userId, name, url, token, remoteFetch } = options;
  if (!URL.canParse(url) || new URL(url).protocol !== 'https:' || new URL(url).username || new URL(url).password) {
    throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Enter a full https:// address without a username or password in it.' });
  }
  const existing = await customRows(db, userId);
  if (existing.length >= MAX_SERVERS) {
    throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: `You can add up to ${MAX_SERVERS} MCP servers.` });
  }
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20).replace(/-$/, '') || 'server';
  let slug = base;
  for (let n = 2; existing.some((row) => meta(row).slug === slug); n++) slug = `${base}-${n}`;
  // The suffix keeps a removed server's id from ever being reused.
  const id: CustomProviderId = `mcp-${slug}-${randomBytes(2).toString('hex')}`;

  const tools = toolsFrom(slug, await withRemote(url, token, remoteFetch, async (client) => (await client.listTools()).tools));
  const secret = encryptSecret(token, buildConnectionAad(userId, id), options.keyring);
  await db.insert(providerConnections).values({
    userId, provider: id, authMethod: 'api_key', status: 'connected', externalAccountName: name,
    encryptedAccessToken: secret.ciphertext, encryptionKeyVersion: secret.keyVersion, scopes: [],
    metadata: { kind: 'mcp', name, slug, url, tools, syncedAt: new Date().toISOString() },
  });
  // OAuth clients copy the endpoint's app list, so a restricted list needs the new id too.
  const endpoints = await db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId, userId));
  for (const endpoint of endpoints) {
    if (!endpoint.allowedProviders.length) continue;
    await db.update(mcpEndpoints).set({ allowedProviders: [...endpoint.allowedProviders, id] }).where(eq(mcpEndpoints.id, endpoint.id));
  }
  await setCustomServerClients(db, userId, id, options.tokenIds);
  return id;
}

export async function syncCustomServer(options: {
  db: AppDatabase; keyring: KeyringConfig; userId: string; id: string; token?: string;
  decrypt: (row: ConnectionRow) => string; remoteFetch?: RemoteFetch;
}) {
  const row = await ownRow(options.db, options.userId, options.id);
  const token = options.token ?? options.decrypt(row);
  const server = meta(row);
  const discovered = toolsFrom(server.slug, await withRemote(server.url, token, options.remoteFetch, async (client) => (await client.listTools()).tools));
  if (options.token !== undefined) {
    const secret = encryptSecret(options.token, buildConnectionAad(row.userId, row.provider), options.keyring);
    await options.db.update(providerConnections)
      .set({ encryptedAccessToken: secret.ciphertext, encryptionKeyVersion: secret.keyVersion }).where(eq(providerConnections.id, row.id));
  }
  return applyTools(options.db, row, discovered);
}

export async function removeCustomServer(db: AppDatabase, userId: string, id: string): Promise<void> {
  const row = await ownRow(db, userId, id);
  await forgetTools(db, userId, meta(row).tools.map((tool) => tool.name));
  // An empty app list means "every app", so never shorten one to nothing.
  const endpoints = await db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId, userId));
  for (const endpoint of endpoints) {
    const rest = endpoint.allowedProviders.filter((value) => value !== id);
    if (!rest.length || rest.length === endpoint.allowedProviders.length) continue;
    await db.update(mcpEndpoints).set({ allowedProviders: rest }).where(eq(mcpEndpoints.id, endpoint.id));
  }
  await db.delete(providerConnections).where(eq(providerConnections.id, row.id));
}
