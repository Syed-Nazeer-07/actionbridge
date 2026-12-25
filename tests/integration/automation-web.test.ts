import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { executionLogs, providerConnections, workflowRuns } from '@actionbridge/db';
import { createTestServer, registerTestUser } from './helpers.js';

const PASSWORD = 'StrongPassword123!';
const SECRET = 'Bearer test-api-key-123456';

/** Stands in for a public API and records what reaches it. It echoes the key, as some APIs do. */
function fakeApi() {
  const calls: Array<{ method: string; url: string; authorization: string | null; body: string }> = [];
  const state = { status: 200 };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const authorization = request.headers.get('authorization');
    calls.push({ method: request.method, url: request.url, authorization, body: await request.text() });
    return Response.json({ items: [{ title: 'First item' }], echo: authorization }, { status: state.status });
  };
  return { calls, state, fetch };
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
  /** A call from another service: no session, no CSRF token. */
  const deliver = async (url: string, body: string, headers: Record<string, string> = {}) => {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
    return { status: response.status, body: (await response.json()) as any };
  };
  const create = async (triggerType: string, steps: unknown[], user = owner) =>
    call('/api/workflows', 'POST', { name: 'Test', triggerType, steps, retryPolicy: { maxAttempts: 1, backoffMs: 10, backoffType: 'fixed' } }, user);
  const runs = (id: string) => bundle.dbHandle.db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, id));
  return { bundle, owner, other, call, deliver, create, runs };
}

const echo = { id: 'echo', name: 'Echo', type: 'transform', outputTemplate: { said: '{{trigger.message}}' } };
const http = (extra: Record<string, unknown>) => ({ id: 'request', name: 'Request', type: 'http', method: 'GET', url: 'https://api.example.test/items', ...extra });

describe('Incoming web address', () => {
  it('starts a run for the holder of the address only, and can be replaced or removed', async () => {
    const { bundle, other, call, deliver, create, runs } = await setup();
    try {
      const made = await create('webhook_incoming', [echo]);
      expect(made.status).toBe(201);
      const id = made.body.workflow.id as string;
      const address = `/api/workflows/${id}/incoming-webhook`;

      expect((await call(address, 'POST', undefined, other)).status).toBe(404);
      const first = (await call(address, 'POST')).body.url as string;
      expect(first).toContain(`/api/hooks/${id}/`);

      const listed = (await call('/api/workflows')).body.workflows[0];
      expect(listed.triggerConfig.hookCreatedAt).toBeTruthy();
      expect(listed.triggerConfig.hookHash).toBeUndefined();

      const accepted = await deliver(first, '{"message":"hello"}');
      expect(accepted.status).toBe(202);
      const [run] = await runs(id);
      expect(run).toMatchObject({ status: 'succeeded', triggerSource: 'webhook_incoming', triggerPayload: { message: 'hello' } });

      expect((await deliver(first.slice(0, -4) + 'aaaa', '{}')).status).toBe(404);
      expect((await fetch(first)).status).toBe(405);
      expect((await deliver(first, 'not json')).status).toBe(400);
      expect((await deliver(first, JSON.stringify({ big: 'x'.repeat(300_000) }))).status).toBe(413);
      expect((await deliver(first, 'message=form', { 'Content-Type': 'application/x-www-form-urlencoded' })).status).toBe(202);
      expect((await deliver(first, 'plain', { 'Content-Type': 'text/plain' })).status).toBe(415);
      expect(await runs(id)).toHaveLength(2);

      // A named delivery runs once however often it is sent; unnamed calls are separate events.
      const named = { 'Idempotency-Key': 'delivery-1' };
      expect((await deliver(first, '{"message":"once"}', named)).body.duplicate).toBe(false);
      expect((await deliver(first, '{"message":"once"}', named)).body.duplicate).toBe(true);
      await deliver(first, '{"message":"again"}');
      await deliver(first, '{"message":"again"}');
      expect(await runs(id)).toHaveLength(5);

      // The stored secret cannot be chosen or cleared through the automation's settings.
      await call(`/api/workflows/${id}`, 'PATCH', { triggerConfig: { hookHash: 'chosen-by-client' } });
      expect((await deliver(first, '{}')).status).toBe(202);

      await call(`/api/workflows/${id}`, 'PATCH', { paused: true });
      expect((await deliver(first, '{}')).status).toBe(409);
      await call(`/api/workflows/${id}`, 'PATCH', { paused: false });

      const second = (await call(address, 'POST')).body.url as string;
      expect((await deliver(first, '{}')).status).toBe(404);
      expect((await deliver(second, '{}')).status).toBe(202);
      expect((await call(address, 'DELETE')).status).toBe(200);
      expect((await deliver(second, '{}')).status).toBe(404);

      // Switching the trigger away and back must not revive an address.
      const third = (await call(address, 'POST')).body.url as string;
      await call(`/api/workflows/${id}`, 'PATCH', { triggerType: 'manual' });
      await call(`/api/workflows/${id}`, 'PATCH', { triggerType: 'webhook_incoming' });
      expect((await deliver(third, '{}')).status).toBe(404);
    } finally {
      await bundle.close();
    }
  });
});

describe('HTTP request step', () => {
  it('reads freely, passes the answer on, and encodes event data into the URL', async () => {
    const api = fakeApi();
    const { bundle, call, create } = await setup(api.fetch);
    try {
      const made = await create('manual', [
        http({ url: 'https://api.example.test/items/{{trigger.note}}?q={{trigger.note}}' }),
        { id: 'first', name: 'First', type: 'transform', outputTemplate: { title: '{{steps.request.data.body.items[0].title}}' } },
      ]);
      expect(made.status).toBe(201);
      const run = await call(`/api/workflows/${made.body.workflow.id}/run`, 'POST', { payload: { note: 'a/b?c=1' } });
      expect(run.body.run.status).toBe('succeeded');
      expect(api.calls).toEqual([{ method: 'GET', url: 'https://api.example.test/items/a%2Fb%3Fc%3D1?q=a%2Fb%3Fc%3D1', authorization: null, body: '' }]);
      const history = (await call(`/api/workflows/${made.body.workflow.id}/runs`)).body.runs[0];
      expect(JSON.stringify(history)).toContain('First item');
      const logs = await bundle.dbHandle.db.select().from(executionLogs);
      expect(logs.map((log) => [log.provider, log.toolName, log.status])).toEqual([['http', 'http_get', 'success']]);
    } finally {
      await bundle.close();
    }
  });

  it('sends nothing before approval, adds the saved key only for its host, and keeps it out of history', async () => {
    const api = fakeApi();
    const { bundle, other, call, create } = await setup(api.fetch);
    try {
      const send = http({ method: 'POST', body: { text: '{{trigger.note}}' }, useKey: true });
      expect((await create('manual', [send])).status).toBe(400);
      const made = await create('manual', [{ ...send, requireRunApproval: true }]);
      expect(made.status).toBe(201);
      const id = made.body.workflow.id as string;

      // Another account's key for the same host is never used.
      expect((await call('/api/http-keys', 'PUT', { host: 'api.example.test', header: 'Authorization', value: 'Bearer someone-else' }, other)).status).toBe(200);
      expect((await call('/api/http-keys', 'PUT', { host: 'api.example.test', header: 'Host', value: 'x' })).status).toBe(400);
      expect((await call('/api/http-keys', 'PUT', { host: 'api.example.test', header: 'Authorization', value: SECRET })).status).toBe(200);
      const keys = (await call('/api/http-keys')).body.keys;
      expect(keys).toEqual([expect.objectContaining({ host: 'api.example.test', header: 'Authorization' })]);
      expect(JSON.stringify(keys)).not.toContain('test-api-key');
      const rows = await bundle.dbHandle.db.select().from(providerConnections);
      expect(JSON.stringify(rows)).not.toContain('test-api-key');
      const endpoint = (await call('/api/mcp/endpoints')).body.endpoints[0];
      expect((await call(`/api/mcp/endpoints/${endpoint.id}/diagnostics`)).body.diagnostics.connectedProviders).toEqual([]);

      const waiting = await call(`/api/workflows/${id}/run`, 'POST', { payload: { note: 'ship it' } });
      expect(waiting.body.run.status).toBe('awaiting_approval');
      expect(api.calls).toEqual([]);
      const approved = await call(`/api/workflows/${id}/runs/${waiting.body.run.id}/approval`, 'POST', { stepId: 'request', decision: 'approve' });
      expect(approved.body.run.status).toBe('succeeded');
      expect(api.calls).toEqual([{ method: 'POST', url: 'https://api.example.test/items', authorization: SECRET, body: '{"text":"ship it"}' }]);
      const history = (await call(`/api/workflows/${id}/runs`)).body.runs[0];
      expect(JSON.stringify(history)).toContain('[REDACTED]');
      expect(JSON.stringify(history)).not.toContain('test-api-key');

      // A refused write is not retried and is left for review.
      api.state.status = 400;
      const automatic = await create('manual', [http({ method: 'POST', allowAutomatedWrite: true })]);
      const failed = await call(`/api/workflows/${automatic.body.workflow.id}/run`, 'POST', { payload: {} });
      expect(failed.body.run.status).toBe('needs_review');
      expect(api.calls).toHaveLength(2);

      expect((await call('/api/http-keys/api.example.test', 'DELETE')).status).toBe(200);
      api.state.status = 200;
      const keyless = await create('manual', [http({ useKey: true })]);
      const blocked = await call(`/api/workflows/${keyless.body.workflow.id}/run`, 'POST', { payload: {} });
      expect(blocked.body.run.status).toBe('failed');
      expect(api.calls).toHaveLength(2);
    } finally {
      await bundle.close();
    }
  });

  it('refuses private addresses, variable hosts and DELETE, and is not reachable outside automations', async () => {
    // No stand-in here: these go through the real guarded fetch.
    const { bundle, call, create } = await setup();
    try {
      for (const url of ['https://127.0.0.1/', 'https://[::ffff:7f00:1]/', 'https://169.254.169.254/latest', 'https://localhost/']) {
        const made = await create('manual', [http({ url })]);
        const run = await call(`/api/workflows/${made.body.workflow.id}/run`, 'POST', { payload: {} });
        expect(run.body.run.status, url).toBe('failed');
      }
      for (const url of ['http://api.example.test/', 'https://{{trigger.host}}/', 'https://api.example.test{{trigger.note}}', 'https://user@api.example.test/']) {
        expect((await create('manual', [http({ url })])).status, url).toBe(400);
      }
      expect((await create('manual', [http({ method: 'DELETE', allowAutomatedWrite: true })])).status).toBe(400);

      const preview = await call('/api/workflows/preview', 'POST', {
        steps: [http({ method: 'POST', url: 'https://api.example.test/{{trigger.note}}', body: { a: 1 } })], payload: { note: 'x y' },
      });
      expect(preview.body).toMatchObject({ providerCalls: 0, steps: [{ status: 'action_not_executed', detail: { url: 'https://api.example.test/x%20y' } }] });

      expect((await call('/api/tools/http_get/execute', 'POST', { arguments: { url: 'https://api.example.test/' } })).status).toBe(404);
      expect((await call('/api/tools')).body.tools.some((tool: any) => tool.name.startsWith('http_'))).toBe(false);
    } finally {
      await bundle.close();
    }
  });
});
