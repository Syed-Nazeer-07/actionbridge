import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import {
  actionApprovals, buildConnectionAad, cleanupExpired, executionLogs, historyDays, providerConnections, workflowRuns,
} from '@actionbridge/db';
import { saveHttpKey } from '@actionbridge/mcp-server';
import { GITHUB_SCOPE_REPO, NOTION_SCOPE_WRITE, SLACK_SCOPE_CHAT_WRITE } from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { AttemptLimit } from '../../apps/api/src/attempt-limit.js';
import { createTestServer, registerTestUser, type TestServerBundle } from './helpers.js';

const password = 'StrongPassword123!';
const issue = { owner: 'acme', repo: 'demo', title: 'Report', body: 'All good.' };

async function userWithGitHub(bundle: TestServerBundle, email: string) {
  const user = await registerTestUser(bundle.baseUrl, { email, name: 'Owner', password });
  const token = encryptSecret('limit-test-token', buildConnectionAad(user.userId, 'github'), parseKeyringFromEnv(bundle.server.ctx.env));
  await bundle.dbHandle.db.insert(providerConnections).values({
    userId: user.userId, provider: 'github', authMethod: 'oauth2', status: 'connected', externalAccountId: 'first-account',
    scopes: [GITHUB_SCOPE_REPO], encryptedAccessToken: token.ciphertext, encryptionKeyVersion: token.keyVersion,
  });
  return user;
}

const write = (bundle: TestServerBundle, userId: string, args: Record<string, unknown> = issue) =>
  bundle.server.ctx.toolEngine.executeTool({ userId, toolName: 'github_create_issue', rawArguments: args, source: 'explorer' });

describe('sign-in limit', () => {
  it('holds for one account however the caller changes its address', async () => {
    const bundle = await createTestServer();
    try {
      await registerTestUser(bundle.baseUrl, { email: 'target@actionbridge.dev', name: 'Target', password });
      await registerTestUser(bundle.baseUrl, { email: 'other@actionbridge.dev', name: 'Other', password });
      let address = 0;
      const login = (email: string, attempt: string) => fetch(`${bundle.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3000', 'x-forwarded-for': `198.51.100.${++address}` },
        body: JSON.stringify({ email, password: attempt }),
      }).then((response) => response.status);

      // Signing in successfully starts the count again.
      expect(await login('target@actionbridge.dev', 'wrong-password')).toBe(401);
      expect(await login('target@actionbridge.dev', password)).toBe(200);

      const guesses = await Promise.all(Array.from({ length: 30 }, () => login('Target@actionbridge.dev', 'wrong-password')));
      expect(guesses.filter((status) => status === 401)).toHaveLength(10);
      expect(guesses.filter((status) => status === 429)).toHaveLength(20);
      expect(await login('target@actionbridge.dev', password)).toBe(429);
      expect(await login('other@actionbridge.dev', password)).toBe(200);
    } finally {
      await bundle.close();
    }
  });

  it('keeps a lockout when a flood of other accounts fills the memory', () => {
    const limit = new AttemptLimit(2, 60_000, 'Locked.', 3);
    limit.take('victim');
    limit.take('victim');
    for (let n = 0; n < 20; n++) limit.take(`other-${n}`);
    expect(() => limit.take('victim')).toThrow('Locked.');
    // With every slot locked, a new key is refused and no lockout is dropped.
    for (const key of ['a', 'b']) { limit.clear('other-18'); limit.clear('other-19'); limit.take(key); limit.take(key); }
    expect(() => limit.take('newcomer')).toThrow('Locked.');
    expect(() => limit.take('victim')).toThrow('Locked.');
  });

  it('limits new accounts per hour across all addresses', async () => {
    const bundle = await createTestServer({ envOverrides: { SIGNUP_HOURLY_LIMIT: '2' } });
    try {
      for (const name of ['one', 'two']) {
        await registerTestUser(bundle.baseUrl, { email: `${name}@actionbridge.dev`, name, password });
      }
      await expect(registerTestUser(bundle.baseUrl, { email: 'three@actionbridge.dev', name: 'three', password }))
        .rejects.toThrow(/Register failed: 429 .*RATE_LIMITED/);
    } finally {
      await bundle.close();
    }
  });
});

describe('stored approvals', () => {
  it('refuses arguments too large to review, and more waiting requests than the limit', async () => {
    const bundle = await createTestServer();
    try {
      const user = await userWithGitHub(bundle, 'caps@actionbridge.dev');
      // Page properties are open-ended, so the tool's own schema does not bound them.
      const token = encryptSecret('limit-test-token', buildConnectionAad(user.userId, 'notion'), parseKeyringFromEnv(bundle.server.ctx.env));
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: user.userId, provider: 'notion', authMethod: 'oauth2', status: 'connected',
        scopes: [NOTION_SCOPE_WRITE], encryptedAccessToken: token.ciphertext, encryptionKeyVersion: token.keyVersion,
      });
      await expect(bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId, toolName: 'notion_update_page_properties', source: 'explorer',
        rawArguments: { pageId: 'page-123456', properties: { note: 'x'.repeat(300 * 1024) } },
      })).rejects.toMatchObject({ statusCode: 413 });
      // A field hidden from the preview still counts towards the size.
      await expect(bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId, toolName: 'notion_update_page_properties', source: 'explorer',
        rawArguments: { pageId: 'page-123456', properties: { secretNote: 'x'.repeat(300 * 1024) } },
      })).rejects.toMatchObject({ statusCode: 413 });
      expect(await bundle.dbHandle.db.select().from(actionApprovals)).toHaveLength(0);

      const results = await Promise.allSettled(Array.from({ length: 30 }, (_, n) => write(bundle, user.userId, { ...issue, title: `A ${n}` })));
      expect(results.every((result) => result.status === 'rejected' && result.reason.code === 'APPROVAL_REQUIRED')).toBe(true);
      const [row] = await bundle.dbHandle.db.select().from(actionApprovals).limit(1);
      const { id: _id, ...copy } = row!;
      await bundle.dbHandle.db.insert(actionApprovals).values(Array.from({ length: 20 }, () => copy));

      // A different tool, so the per-tool call limit is not what answers.
      await expect(bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId, toolName: 'github_add_issue_comment', source: 'explorer',
        rawArguments: { owner: 'acme', repo: 'demo', issueNumber: 1, body: 'One more' },
      })).rejects.toMatchObject({ code: 'RATE_LIMITED', statusCode: 429 });

      // A request that has waited more than a day still counts.
      await bundle.dbHandle.db.update(actionApprovals).set({
        createdAt: new Date(Date.now() - 25 * 60 * 60_000), expiresAt: new Date(Date.now() + 60 * 60_000),
      }).where(eq(actionApprovals.userId, user.userId));
      await expect(bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId, toolName: 'github_add_issue_comment', source: 'explorer',
        rawArguments: { owner: 'acme', repo: 'demo', issueNumber: 1, body: 'Still full' },
      })).rejects.toMatchObject({ code: 'RATE_LIMITED', statusCode: 429 });

      // Deciding one makes room again.
      await bundle.dbHandle.db.update(actionApprovals).set({ status: 'denied' }).where(eq(actionApprovals.id, row!.id));
      await expect(bundle.server.ctx.toolEngine.executeTool({
        userId: user.userId, toolName: 'github_add_issue_comment', source: 'explorer',
        rawArguments: { owner: 'acme', repo: 'demo', issueNumber: 1, body: 'One more' },
      })).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    } finally {
      await bundle.close();
    }
  });

  it('voids an approval when a different account is connected', async () => {
    const bundle = await createTestServer();
    try {
      const user = await userWithGitHub(bundle, 'binding@actionbridge.dev');
      await expect(write(bundle, user.userId)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
      const [approval] = await bundle.dbHandle.db.select().from(actionApprovals);
      await bundle.dbHandle.db.update(actionApprovals).set({ status: 'approved' }).where(eq(actionApprovals.id, approval!.id));
      const frozen = { userId: user.userId, toolName: 'github_create_issue', expectedProvider: 'github' as const, rawArguments: issue };
      const before = await bundle.server.ctx.toolEngine.prepareWorkflowApproval(frozen);

      await bundle.dbHandle.db.update(providerConnections).set({ externalAccountId: 'second-account' })
        .where(eq(providerConnections.userId, user.userId));

      await expect(write(bundle, user.userId, { ...issue, _approvalId: approval!.id }))
        .rejects.toMatchObject({ code: 'APPROVAL_INVALID' });
      const after = await bundle.server.ctx.toolEngine.prepareWorkflowApproval(frozen);
      expect(after.argumentsHash).not.toBe(before.argumentsHash);
    } finally {
      await bundle.close();
    }
  });

  it('refuses an approved automation write when the account changes before it is sent', async () => {
    const posts: string[] = [];
    const bundle = await createTestServer({ fetchImpl: async (input) => {
      posts.push(String(input));
      return Response.json({ ok: true, channel: 'C123', ts: '1.0', message: { text: 'hello' } });
    } });
    try {
      const user = await registerTestUser(bundle.baseUrl, { email: 'dispatch@actionbridge.dev', name: 'Owner', password });
      const token = encryptSecret('xoxb-test-only', buildConnectionAad(user.userId, 'slack'), parseKeyringFromEnv(bundle.server.ctx.env));
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: user.userId, provider: 'slack', authMethod: 'bot_token', status: 'connected', externalAccountId: 'first-workspace',
        scopes: [SLACK_SCOPE_CHAT_WRITE], encryptedAccessToken: token.ciphertext, encryptionKeyVersion: token.keyVersion,
      });
      const engine = bundle.server.ctx.toolEngine;
      const call = { userId: user.userId, toolName: 'slack_send_message', rawArguments: { channelId: 'C123', text: 'hello' } };
      const approved = await engine.prepareWorkflowApproval({ ...call, expectedProvider: 'slack' });
      const dispatch = () => engine.executeTool({
        ...call, source: 'workflow', workflowRunId: randomUUID(), workflowWriteAuthorized: true, approvedHash: approved.argumentsHash,
      });
      await expect(dispatch()).resolves.toMatchObject({ ok: true });

      // The same check inside a real run: the account changes after the approval was compared.
      const headers = { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken };
      const created = await fetch(`${bundle.baseUrl}/api/workflows`, { method: 'POST', headers, body: JSON.stringify({
        name: 'Send', triggerType: 'manual', retryPolicy: { maxAttempts: 1, backoffMs: 10, backoffType: 'fixed' },
        steps: [{ id: 'send', name: 'Send', type: 'action', provider: 'slack', toolName: 'slack_send_message', requireRunApproval: true, inputMapping: { channelId: 'C123', text: 'hello' } }],
      }) });
      const { workflow } = await created.json() as { workflow: { id: string } };
      const started = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/run`, { method: 'POST', headers, body: '{}' });
      const { run } = await started.json() as { run: { id: string } };

      const original = engine.prepareWorkflowApproval.bind(engine);
      const spy = vi.spyOn(engine, 'prepareWorkflowApproval').mockImplementation(async (params) => {
        const result = await original(params);
        await bundle.dbHandle.db.update(providerConnections).set({ externalAccountId: 'second-workspace' })
          .where(eq(providerConnections.userId, user.userId));
        return result;
      });
      await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/runs/${run.id}/approval`, {
        method: 'POST', headers, body: JSON.stringify({ stepId: 'send', decision: 'approve' }),
      });
      spy.mockRestore();

      expect(posts).toHaveLength(1);
      const [row] = await bundle.dbHandle.db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id));
      // Nothing was sent, so the run failed and has no outcome to verify.
      expect(row?.status).toBe('failed');
      await expect(dispatch()).rejects.toMatchObject({ code: 'APPROVAL_INVALID' });
      expect(posts).toHaveLength(1);
    } finally {
      await bundle.close();
    }
  });

  it('voids an automation approval when the saved key is replaced', async () => {
    let calls = 0;
    const bundle = await createTestServer({ remoteFetch: async () => { calls++; return Response.json({ ok: true }); } });
    try {
      const user = await registerTestUser(bundle.baseUrl, { email: 'keys@actionbridge.dev', name: 'Owner', password });
      const keyring = parseKeyringFromEnv(bundle.server.ctx.env);
      const save = (value: string) => saveHttpKey(bundle.dbHandle.db, keyring, user.userId, { host: 'api.example.com', header: 'Authorization', value });
      const engine = bundle.server.ctx.toolEngine;
      const call = { userId: user.userId, toolName: 'http_post', rawArguments: { url: 'https://api.example.com/items', body: { a: 1 }, useKey: true } };
      const approve = () => engine.prepareWorkflowApproval({ ...call, expectedProvider: 'http' });
      const dispatch = (approvedHash: string) => engine.executeTool({
        ...call, source: 'workflow', workflowRunId: randomUUID(), workflowWriteAuthorized: true, approvedHash,
      });

      await save('Bearer first-test-key');
      const first = await approve();
      await save('Bearer second-test-key');
      await expect(dispatch(first.argumentsHash)).rejects.toMatchObject({ code: 'APPROVAL_INVALID' });
      expect(calls).toBe(0);
      const second = await approve();
      expect(second.argumentsHash).not.toBe(first.argumentsHash);
      await expect(dispatch(second.argumentsHash)).resolves.toMatchObject({ ok: true });
      expect(calls).toBe(1);
    } finally {
      await bundle.close();
    }
  });

  it('removes history only past the retention period', async () => {
    const bundle = await createTestServer();
    try {
      const user = await userWithGitHub(bundle, 'history@actionbridge.dev');
      await expect(write(bundle, user.userId)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
      await expect(write(bundle, user.userId, { ...issue, title: 'Old' })).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
      const db = bundle.dbHandle.db;
      const old = new Date(Date.now() - 91 * 24 * 60 * 60_000);
      const [approval] = await db.select().from(actionApprovals).limit(1);
      const [log] = await db.select().from(executionLogs).limit(1);
      await db.update(actionApprovals).set({ expiresAt: old }).where(eq(actionApprovals.id, approval!.id));
      await db.update(executionLogs).set({ createdAt: old }).where(eq(executionLogs.id, log!.id));

      expect(await cleanupExpired(db, true)).toMatchObject({ approvals: 0, activity: 0 });
      expect(await cleanupExpired(db, true, 500, 90)).toMatchObject({ approvals: 1, activity: 1 });
      expect(await db.select().from(actionApprovals)).toHaveLength(1);
      expect(await db.select().from(executionLogs)).toHaveLength(1);

      expect(historyDays({})).toBe(90);
      expect(historyDays({ ACTIVITY_RETENTION_DAYS: '30' })).toBe(30);
      expect(historyDays({ ACTIVITY_RETENTION_DAYS: '0' })).toBe(0);
      expect(historyDays({ ACTIVITY_RETENTION_DAYS: '9O' })).toBe(0);
    } finally {
      await bundle.close();
    }
  });
});
