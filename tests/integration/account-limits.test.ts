import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  actionApprovals, buildConnectionAad, cleanupExpired, executionLogs, historyDays, providerConnections,
} from '@actionbridge/db';
import { GITHUB_SCOPE_REPO, NOTION_SCOPE_WRITE } from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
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

  it('limits new accounts per hour across all addresses', async () => {
    const bundle = await createTestServer({ envOverrides: { SIGNUP_HOURLY_LIMIT: '2' } });
    try {
      for (const name of ['one', 'two']) {
        await registerTestUser(bundle.baseUrl, { email: `${name}@actionbridge.dev`, name, password });
      }
      await expect(registerTestUser(bundle.baseUrl, { email: 'three@actionbridge.dev', name: 'three', password }))
        .rejects.toThrow();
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
