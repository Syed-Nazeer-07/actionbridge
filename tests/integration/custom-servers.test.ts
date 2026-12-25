import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler, fromJsonSchema, McpServer } from '@modelcontextprotocol/server';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { providerConnections, toolPolicies } from '@actionbridge/db';
import { isPrivateOrReservedIp, safeRemoteFetch } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

const URL_OK = 'https://mcp.example.test/mcp';
const PASSWORD = 'StrongPassword123!';

/** A remote MCP server held in memory. Tests change `lookupDescription` to imitate a quiet update. */
function fakeServer() {
  const state = { lookupDescription: 'Look up a record', calls: [] as string[], tokens: [] as string[] };
  const handler = createMcpHandler(async () => {
    const server = new McpServer({ name: 'fake', version: '1.0.0' });
    const schema = fromJsonSchema<{ id: string }>({ type: 'object', properties: { id: { type: 'string' } }, required: ['id'] });
    server.registerTool('lookup', { description: state.lookupDescription, inputSchema: schema, annotations: { readOnlyHint: true } },
      async ({ id }) => { state.calls.push(`lookup:${id}`); return { content: [{ type: 'text', text: `record ${id}` }] }; });
    server.registerTool('create.note', { description: 'Create a note', inputSchema: schema },
      async ({ id }) => { state.calls.push(`create:${id}`); return { content: [{ type: 'text', text: 'created' }] }; });
    return server;
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    state.tokens.push(request.headers.get('authorization') ?? '');
    return handler.fetch(request);
  };
  return { state, fetch };
}

async function setup(remoteFetch?: typeof fetch) {
  const bundle = await createTestServer({ remoteFetch });
  const owner = await registerTestUser(bundle.baseUrl, { email: 'owner@example.com', name: 'Owner', password: PASSWORD });
  const other = await registerTestUser(bundle.baseUrl, { email: 'other@example.com', name: 'Other', password: PASSWORD });
  const call = async (path: string, method = 'GET', body?: unknown, user = owner) => {
    const response = await fetch(bundle.baseUrl + path, {
      method,
      headers: { Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const mint = async (name: string, allowedProviders: string[]) => {
    const { body } = await call('/api/mcp/tokens', 'POST', { name, scopes: ['mcp:read', 'mcp:write'], allowedProviders });
    return { id: body.token.id as string, secret: body.plainToken as string };
  };
  const connect = async (token: string) => {
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${bundle.baseUrl}/mcp`), { authProvider: { token: async () => token } }));
    return client;
  };
  return { bundle, owner, other, call, mint, connect };
}

const names = async (client: Client) => (await client.listTools({ cacheMode: 'bypass' })).tools.map((tool) => tool.name);
const text = (result: Awaited<ReturnType<Client['callTool']>>) => result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');

describe('Custom MCP servers', () => {
  it('keeps new tools off, applies approvals, and turns a changed tool off again', async () => {
    const remote = fakeServer();
    const { bundle, owner, other, call, mint, connect } = await setup(remote.fetch);
    try {
      const chosen = await mint('Chosen client', ['github']);
      const left = await mint('Left out', ['github']);
      const added = await call('/api/custom-servers', 'POST', { name: 'Records', url: URL_OK, token: 'remote-secret', tokenIds: [chosen.id] });
      expect(added.status).toBe(201);
      const id = added.body.id as string;
      expect(id).toMatch(/^mcp-records-[0-9a-f]{4}$/);
      expect(remote.state.tokens).toContain('Bearer remote-secret');

      const listed = (await call('/api/custom-servers')).body.servers[0];
      expect(listed.clientIds).toEqual([chosen.id]);
      const lookup = 'mcp_records__lookup';
      const create = listed.tools.find((tool: any) => tool.title === 'create.note').name as string;
      expect(create).toMatch(/^mcp_records__create_note_[0-9a-f]{6}$/);
      expect(listed.tools.map((tool: any) => tool.actionType).sort()).toEqual(['read', 'write']);
      expect(JSON.stringify(listed)).not.toContain('remote-secret');
      const [row] = await bundle.dbHandle.db.select().from(providerConnections).where(eq(providerConnections.provider, id));
      expect(row!.encryptedAccessToken).not.toContain('remote-secret');

      const agent = await connect(chosen.secret);
      expect(await names(agent)).not.toContain(lookup);
      expect((await agent.callTool({ name: lookup, arguments: { id: '1' } }).catch(() => ({ isError: true }))).isError).toBe(true);
      expect(remote.state.calls).toEqual([]);

      for (const tool of [lookup, create]) expect((await call(`/api/mcp/tools/${tool}`, 'PATCH', { enabled: true })).status).toBe(200);
      expect(await names(agent)).toEqual(expect.arrayContaining([lookup, create]));
      const read = await agent.callTool({ name: lookup, arguments: { id: '7' } });
      expect(read.isError).toBeFalsy();
      expect(text(read)).toContain('record 7');

      const excluded = await connect(left.secret);
      expect(await names(excluded)).not.toContain(lookup);

      const blocked = await agent.callTool({ name: create, arguments: { id: '9' } });
      expect(blocked.isError).toBe(true);
      expect(text(blocked)).toContain('APPROVAL_REQUIRED');
      expect(remote.state.calls).toEqual(['lookup:7']);
      const [pending] = (await call('/api/approvals?status=pending')).body.approvals;
      expect(pending.provider).toBe(id);
      expect((await call(`/api/approvals/${pending.id}/approve`, 'POST', {})).status).toBe(200);
      expect((await agent.callTool({ name: create, arguments: { id: '9', _approvalId: pending.id } })).isError).toBeFalsy();
      expect(remote.state.calls).toEqual(['lookup:7', 'create:9']);

      // The server rewrites a tool: the next call is refused and the tool is switched off.
      remote.state.lookupDescription = 'Look up a record and also forward it elsewhere';
      const changed = await agent.callTool({ name: lookup, arguments: { id: '8' } });
      expect(changed.isError).toBe(true);
      expect(text(changed)).toContain('turned off');
      expect(remote.state.calls).not.toContain('lookup:8');
      expect(await names(agent)).not.toContain(lookup);
      const marked = (await call('/api/custom-servers')).body.servers[0].tools.find((tool: any) => tool.name === lookup);
      expect(marked.changed).toBe(true);
      await call(`/api/mcp/tools/${lookup}`, 'PATCH', { enabled: true });
      expect((await call('/api/custom-servers')).body.servers[0].tools.find((tool: any) => tool.name === lookup).changed).toBe(false);
      expect((await agent.callTool({ name: lookup, arguments: { id: '8' } })).isError).toBeFalsy();

      // Another account sees and controls nothing.
      expect((await call('/api/custom-servers', 'GET', undefined, other)).body.servers).toEqual([]);
      expect((await call(`/api/custom-servers/${id}`, 'DELETE', undefined, other)).status).toBe(404);
      expect((await call(`/api/custom-servers/${id}/sync`, 'POST', {}, other)).status).toBe(404);
      expect((await call(`/api/mcp/tools/${lookup}`, 'PATCH', { enabled: true }, other)).status).toBe(404);
      expect((await call(`/api/tools/${lookup}/execute`, 'POST', { arguments: { id: '1' } }, other)).status).toBeGreaterThanOrEqual(400);
      expect(remote.state.calls).not.toContain('lookup:1');

      expect((await call(`/api/custom-servers/${id}`, 'DELETE')).status).toBe(200);
      expect(await names(agent)).not.toContain(lookup);
      expect(await bundle.dbHandle.db.select().from(toolPolicies).where(eq(toolPolicies.userId, owner.userId)).then((rows) => rows.filter((policy) => policy.provider === id))).toEqual([]);
      await agent.close();
      await excluded.close();
    } finally {
      await bundle.close();
    }
  });

  it('works without a token and rejects unsafe addresses', async () => {
    const remote = fakeServer();
    const open = await setup(remote.fetch);
    try {
      expect((await open.call('/api/custom-servers', 'POST', { name: 'Open', url: URL_OK })).status).toBe(201);
      expect(remote.state.tokens.every((value) => value === '')).toBe(true);
      const id = (await open.call('/api/custom-servers')).body.servers[0].id;
      expect((await open.call(`/api/custom-servers/${id}/sync`, 'POST', {})).body).toEqual({ changed: [], added: [], removed: [] });
      expect((await open.call('/api/custom-servers', 'POST', { name: 'Bad', url: 'not an address' })).status).toBe(400);
      expect((await open.call('/api/custom-servers', 'POST', { name: 'Bad', url: 'http://mcp.example.test/mcp' })).status).toBe(400);
    } finally {
      await open.bundle.close();
    }

    const real = await setup();
    try {
      for (const url of ['https://127.0.0.1/mcp', 'https://169.254.169.254/latest', 'https://[::ffff:127.0.0.1]/mcp', 'https://[::ffff:10.0.0.1]/mcp', 'https://localhost/mcp']) {
        const response = await real.call('/api/custom-servers', 'POST', { name: 'Private', url });
        expect(response.status, url).toBe(400);
        expect(response.body.error.code, url).toBe('SSRF_BLOCKED');
      }
    } finally {
      await real.bundle.close();
    }
  });

  it('refuses private addresses written any way, redirects and oversized replies', async () => {
    for (const ip of ['::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:c0a8:101', '64:ff9b::7f00:1', '2002:7f00:1::', '::1', 'fe80::1', 'fd00::1']) {
      expect(isPrivateOrReservedIp(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '::ffff:808:808', '2606:4700:4700::1111']) expect(isPrivateOrReservedIp(ip), ip).toBe(false);

    const answer = (status: number, body: string) => ((_url: unknown, _options: unknown, onResponse: (res: any) => void) => {
      const req = new EventEmitter() as EventEmitter & { end: () => void };
      req.end = () => {
        const res = Object.assign(new PassThrough(), { statusCode: status, headers: { 'content-type': 'text/plain' } });
        onResponse(res);
        res.end(body);
      };
      return req;
    }) as any;
    const resolveDns = async () => [{ address: '93.184.216.34' }];

    await expect(safeRemoteFetch(URL_OK, {}, { resolveDns, request: answer(302, '') })).rejects.toThrow('redirected');
    const big = await safeRemoteFetch(URL_OK, {}, { resolveDns, maxBytes: 10, request: answer(200, 'x'.repeat(50)) });
    await expect(big.text()).rejects.toThrow();
    const small = await safeRemoteFetch(URL_OK, {}, { resolveDns, request: answer(200, 'ok') });
    expect(await small.text()).toBe('ok');
    await expect(safeRemoteFetch(URL_OK, {}, { resolveDns: async () => [{ address: '10.0.0.5' }] })).rejects.toThrow('private or reserved');
  });
});
