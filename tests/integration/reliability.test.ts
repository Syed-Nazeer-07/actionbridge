import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { mcpAccessTokens, providerConnections, sessions, toolPolicies, users, workflows } from '@actionbridge/db';
import { createTestServer, registerTestUser } from './helpers.js';
import { cleanOnce } from '../../apps/worker/src/cleanup.js';
import { lateRun, overdueBy } from '../../apps/web/lib/late.js';

type Bundle = Awaited<ReturnType<typeof createTestServer>>;
type Account = Awaited<ReturnType<typeof registerTestUser>>;
const password = 'StrongPassword123!';
const botToken = '123456789:test-bot-token-AAAAAAAAAAAAAAAAAAAA';
const emailEnv = { EMAIL_FROM: 'hello@example.test', RESEND_API_KEY: 'test-resend-key' };

const call = (bundle: Bundle, path: string, method = 'GET', body?: unknown, user?: Account) => fetch(bundle.baseUrl + path, {
  method,
  headers: {
    ...(user ? { Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken } : {}),
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

describe('Approval notices', () => {
  it('saves only a destination that receives the test, then tells the owner what waits', async () => {
    const sent: { chat_id?: string; text: string }[] = [];
    let refuse = true;
    const bundle = await createTestServer({ fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.endsWith('/getMe')) return Response.json({ ok: true, result: { id: 1, is_bot: true, first_name: 'Test', username: 'test_bot' } });
      if (refuse) return Response.json({ ok: false, error_code: 400, description: 'chat not found' }, { status: 400 });
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, result: { message_id: 1 } });
    } });
    try {
      const owner = await registerTestUser(bundle.baseUrl, { email: 'notices@example.test', name: 'Owner', password });
      const put = (body: unknown) => call(bundle, '/api/notifications', 'PUT', body, owner);
      expect((await put({ channel: 'telegram', target: '42' })).status).toBe(400);
      expect((await call(bundle, '/api/integrations/telegram/connect-token', 'POST', { authMethod: 'bot_token', token: botToken }, owner)).status).toBe(200);

      expect((await put({ channel: 'telegram', target: '42' })).ok).toBe(false);
      expect(await (await call(bundle, '/api/notifications', 'GET', undefined, owner)).json()).toMatchObject({ channel: null, connected: ['telegram'] });

      refuse = false;
      expect(await (await put({ channel: 'telegram', target: '42' })).json()).toMatchObject({ channel: 'telegram', target: '42' });
      expect(sent).toHaveLength(1);

      await call(bundle, '/api/mcp/tokens', 'POST', { name: 'Laptop', scopes: ['mcp:read', 'mcp:write'] }, owner);
      const [client] = await bundle.dbHandle.db.select().from(mcpAccessTokens).where(eq(mcpAccessTokens.userId, owner.userId));
      await bundle.dbHandle.db.update(toolPolicies).set({ enabled: true }).where(eq(toolPolicies.userId, owner.userId));
      const ask = (source: 'mcp' | 'explorer') => bundle.server.ctx.toolEngine.executeTool({
        userId: owner.userId, toolName: 'telegram_send_message', rawArguments: { chatId: '7', text: 'hello ' + source }, source,
        ...(source === 'mcp' ? { mcpTokenId: client!.id, endpointId: owner.endpointId } : {}),
      }).catch((error) => error);
      // Someone already looking at the dashboard does not need a message.
      expect(await ask('explorer')).toMatchObject({ code: 'APPROVAL_REQUIRED' });
      expect(await ask('mcp')).toMatchObject({ code: 'APPROVAL_REQUIRED' });
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]!.chat_id).toBe('42');
      expect(sent[1]!.text).toContain('http://127.0.0.1:3000/approvals');
      expect(JSON.stringify(sent)).not.toContain(botToken);

      // Reconnecting the same bot keeps the destination.
      await call(bundle, '/api/integrations/telegram/connect-token', 'POST', { authMethod: 'bot_token', token: botToken }, owner);
      expect(await (await call(bundle, '/api/notifications', 'GET', undefined, owner)).json()).toMatchObject({ channel: 'telegram', target: '42' });

      const made = await (await call(bundle, '/api/workflows', 'POST', {
        name: 'Release note', triggerType: 'manual',
        steps: [{ id: 'tell', name: 'Tell', type: 'action', provider: 'telegram', toolName: 'telegram_send_message', inputMapping: { chatId: '7', text: 'shipped' }, requireRunApproval: true }],
        retryPolicy: { maxAttempts: 1, backoffMs: 10, backoffType: 'fixed' },
      }, owner)).json() as { workflow: { id: string } };
      expect((await call(bundle, `/api/workflows/${made.workflow.id}/run`, 'POST', { payload: {} }, owner)).ok).toBe(true);
      await vi.waitFor(() => expect(sent.some((message) => message.text.includes('"Release note"') && message.text.includes('/workflows'))).toBe(true), { timeout: 10_000 });

      expect((await put({ channel: null })).status).toBe(200);
      const [row] = await bundle.dbHandle.db.select().from(providerConnections).where(eq(providerConnections.userId, owner.userId));
      expect(row!.metadata?.noticeTarget).toBeUndefined();
    } finally { await bundle.close(); }
  });
});

describe('Account email', () => {
  it('stays off until a sender is configured', async () => {
    const bundle = await createTestServer({ envOverrides: { EMAIL_FROM: '', RESEND_API_KEY: '', BREVO_API_KEY: '' } });
    try {
      expect(await (await call(bundle, '/api/auth/email')).json()).toEqual({ enabled: false });
      expect((await call(bundle, '/api/auth/password/forgot', 'POST', { email: 'a@example.test' })).status).toBe(503);
    } finally { await bundle.close(); }
  });

  it('confirms an address and resets a password with links that cannot be reused or forged', async () => {
    const mail: { to: string[]; subject: string; text: string }[] = [];
    const bundle = await createTestServer({ envOverrides: emailEnv, fetchImpl: async (input, init) => {
      expect(String(input)).toBe('https://api.resend.com/emails');
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer test-resend-key');
      mail.push(JSON.parse(String(init?.body)));
      return Response.json({ id: 'mail' });
    } });
    const token = (text: string) => /#token=(\S+)/.exec(text)![1]!;
    try {
      const owner = await registerTestUser(bundle.baseUrl, { email: 'owner@example.test', name: 'Owner', password });
      await vi.waitFor(() => expect(mail).toHaveLength(1));
      const status = async () => (await call(bundle, '/api/auth/email/verification', 'GET', undefined, owner)).json();
      expect(await status()).toEqual({ enabled: true, verified: false });

      await call(bundle, '/api/mcp/tokens', 'POST', { name: 'Laptop', scopes: ['mcp:read'] }, owner);
      await bundle.dbHandle.db.insert(workflows).values({ userId: owner.userId, name: 'Mine', triggerType: 'manual', steps: [] });

      const forgot = (email: string) => call(bundle, '/api/auth/password/forgot', 'POST', { email });
      const unknown = await forgot('nobody@example.test');
      const known = await forgot('OWNER@example.test');
      expect([unknown.status, await unknown.json()]).toEqual([known.status, await known.json()]);
      await vi.waitFor(() => expect(mail).toHaveLength(2));
      expect(mail[1]!.to).toEqual(['owner@example.test']);
      await forgot('owner@example.test');
      const link = token(mail[1]!.text);

      const reset = (value: string) => call(bundle, '/api/auth/password/reset', 'POST', { token: value, password: 'AnotherPassword456!' });
      expect((await reset(link.slice(0, -2) + (link.endsWith('AA') ? 'BB' : 'AA'))).status).toBe(400);
      // A verification link cannot be turned into a reset link.
      expect((await reset(token(mail[0]!.text))).status).toBe(400);
      expect((await reset(link)).status).toBe(200);
      expect((await reset(link)).status).toBe(400);
      expect(mail).toHaveLength(2);

      expect((await call(bundle, '/api/auth/me', 'GET', undefined, owner)).status).toBe(401);
      const open = await bundle.dbHandle.db.select().from(sessions).where(eq(sessions.userId, owner.userId));
      expect(open.every((session) => session.revokedAt)).toBe(true);
      const tokens = await bundle.dbHandle.db.select().from(mcpAccessTokens).where(eq(mcpAccessTokens.userId, owner.userId));
      expect(tokens).toHaveLength(1);
      expect(tokens[0]!.revokedAt).toBeTruthy();
      const [workflow] = await bundle.dbHandle.db.select().from(workflows).where(eq(workflows.userId, owner.userId));
      expect(workflow!.paused).toBe(true);
      expect((await call(bundle, '/api/auth/login', 'POST', { email: 'owner@example.test', password })).status).toBe(401);
      expect((await call(bundle, '/api/auth/login', 'POST', { email: 'owner@example.test', password: 'AnotherPassword456!' })).status).toBe(200);

      // Using the emailed link also proved the address.
      const [user] = await bundle.dbHandle.db.select().from(users).where(eq(users.id, owner.userId));
      expect(user!.emailVerifiedAt).toBeTruthy();

      await bundle.dbHandle.db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, owner.userId));
      expect((await call(bundle, '/api/auth/email/verify', 'POST', { token: link })).status).toBe(400);
      expect((await call(bundle, '/api/auth/email/verify', 'POST', { token: token(mail[0]!.text) })).status).toBe(200);
      const [again] = await bundle.dbHandle.db.select().from(users).where(eq(users.id, owner.userId));
      expect(again!.emailVerifiedAt).toBeTruthy();
    } finally { await bundle.close(); }
  });
});

describe('Cleanup and late schedules', () => {
  it('removes only what has expired', async () => {
    const bundle = await createTestServer();
    try {
      const owner = await registerTestUser(bundle.baseUrl, { email: 'cleanup@example.test', name: 'Owner', password });
      await bundle.dbHandle.db.insert(sessions).values({ userId: owner.userId, tokenHash: 'expired', csrfToken: 'x', expiresAt: new Date(Date.now() - 1000) });
      expect(await cleanOnce(bundle.dbHandle.db)).toBe(1);
      expect((await call(bundle, '/api/auth/me', 'GET', undefined, owner)).status).toBe(200);
    } finally { await bundle.close(); }
  });

  it('reports lateness only past five minutes', () => {
    const at = '2026-01-01T10:00:00.000Z';
    expect(lateRun(at, '2026-01-01T10:04:00.000Z')).toBeNull();
    expect(lateRun(at, '2026-01-01T10:42:00.000Z')).toBe('42 min');
    expect(lateRun(undefined, at)).toBeNull();
    expect(overdueBy(at, Date.parse('2026-01-01T13:00:00.000Z'))).toBe('3 hours');
    expect(overdueBy(null)).toBeNull();
  });
});
