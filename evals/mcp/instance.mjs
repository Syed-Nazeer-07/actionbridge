// A throwaway ActionBridge API: in-memory database, fake providers, two test users.
// It listens on 127.0.0.1 only and never reads .env or any real credential.
import { randomBytes } from 'node:crypto';
import { createApiServer } from '../../apps/api/dist/app.js';
import { createDatabase, runMigrations, actionApprovals, executionLogs, providerConnections, mcpEndpoints, toolPolicies, buildConnectionAad } from '@actionbridge/db';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { createDefaultProviderRegistry } from '@actionbridge/providers';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { eq } from 'drizzle-orm';
import { createFakeFetch } from './fixtures.mjs';

export async function startInstance(port = 4517) {
  const base = `http://127.0.0.1:${port}`;
  const env = {
    NODE_ENV: 'test',
    QUEUE_DRIVER: 'memory',
    APP_BASE_URL: 'http://127.0.0.1:3000',
    API_BASE_URL: base,
    // Random per run: the database is in memory and dies with the process.
    ENCRYPTION_MASTER_KEYS: `1:${randomBytes(32).toString('hex')}`,
    ENCRYPTION_ACTIVE_KEY_VERSION: '1',
  };
  const outbound = [];
  const tokenOwners = new Map();
  const dbHandle = await createDatabase('pglite://memory');
  await runMigrations(dbHandle);
  const fetchImpl = createFakeFetch(tokenOwners, outbound);
  const server = await createApiServer({ dbHandle, env, fetchImpl, queueDriver: 'memory', loggerLevel: 'silent' });
  await server.app.listen({ port, host: '127.0.0.1' });
  const db = dbHandle.db;
  const registry = createDefaultProviderRegistry();
  const keyring = parseKeyringFromEnv(env);

  async function addUser(account, providers) {
    let cookie = '';
    let csrf = '';
    async function api(path, body, method = 'POST', extra = {}) {
      const res = await fetch(base + path, {
        method,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), origin: env.APP_BASE_URL, cookie, 'x-csrf-token': csrf, ...extra },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      const set = res.headers.getSetCookie?.() ?? [];
      if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
      if (data.csrfToken) csrf = data.csrfToken;
      return { status: res.status, data };
    }
    const reg = await api('/api/auth/register', { name: account, email: `${account}@example.com`, password: randomBytes(18).toString('base64url') });
    if (reg.status >= 300) throw new Error(`register failed: ${reg.status} ${JSON.stringify(reg.data)}`);
    const userId = reg.data.user.id;
    const tools = registry.listTools().filter((t) => providers === 'all' || providers.includes(t.provider));
    for (const provider of new Set(tools.map((t) => t.provider))) {
      // Telegram checks the token's shape before calling out.
      const token = provider === 'telegram' ? `${account === 'alex' ? 111111111 : 222222222}:${'A'.repeat(35)}` : `fake-${account}-${provider}`;
      tokenOwners.set(token, account);
      const enc = encryptSecret(token, buildConnectionAad(userId, provider), keyring);
      const scopes = [...new Set(tools.filter((t) => t.provider === provider).flatMap((t) => t.requiredScopes))];
      await db.insert(providerConnections).values({
        userId, provider, authMethod: 'pat', status: 'connected', externalAccountId: `${account}-${provider}`,
        externalAccountName: account, scopes, encryptedAccessToken: enc.ciphertext, encryptionKeyVersion: enc.keyVersion,
      });
    }
    const [endpoint] = await db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId, userId));
    // Every tool on; writes on "Ask". Replaces the defaults made at sign-up.
    await db.delete(toolPolicies).where(eq(toolPolicies.endpointId, endpoint.id));
    await db.insert(toolPolicies).values(tools.map((t) => ({
      userId, endpointId: endpoint.id, provider: t.provider, toolName: t.name,
      enabled: true, requireApproval: t.actionType !== 'read', maxCallsPerMinute: 300,
    })));

    async function token(name, options = {}) {
      const r = await api('/api/mcp/tokens', { name, scopes: ['mcp:tools'], ...options });
      if (r.status !== 201) throw new Error(`token mint failed: ${r.status} ${JSON.stringify(r.data)}`);
      return { plain: r.data.plainToken, id: r.data.token.id };
    }
    return { account, userId, endpoint, api, token };
  }

  async function connect(plainToken, path = '/mcp') {
    const client = new Client({ name: 'eval', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(base + path), { requestInit: { headers: { Authorization: `Bearer ${plainToken}` } } }));
    return client;
  }

  return {
    base, env, db, registry, outbound, addUser, connect,
    logs: () => db.select().from(executionLogs),
    approvals: () => db.select().from(actionApprovals),
    close: async () => { await server.app.close(); await dbHandle.close?.(); },
  };
}
