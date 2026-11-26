import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { actionApprovals } from '@actionbridge/db';
import { createTestServer, registerTestUser } from './helpers.js';

describe('Approval lifecycle transitions', () => {
  it('guards expiry, concurrent decisions, revocation and tenant ownership', async () => {
    const bundle = await createTestServer();
    try {
      const owner = await registerTestUser(bundle.baseUrl, { email: 'approval-owner@actionbridge.dev', name: 'Owner', password: 'StrongPassword123!' });
      const other = await registerTestUser(bundle.baseUrl, { email: 'approval-other@actionbridge.dev', name: 'Other', password: 'StrongPassword123!' });
      const seed = async (status: 'pending' | 'approved' | 'consumed', expired = false) => {
        const [row] = await bundle.dbHandle.db.insert(actionApprovals).values({
          userId: owner.userId, provider: 'slack', toolName: 'slack_send_message', riskLevel: 'write',
          argumentsHash: 'test-hash', summary: 'Test approval', status, requestedBySource: 'explorer',
          expiresAt: new Date(Date.now() + (expired ? -60000 : 60000)),
        }).returning();
        return row!;
      };
      const decide = (id: string, decision: 'approve' | 'deny', user = owner) => fetch(`${bundle.baseUrl}/api/approvals/${id}/${decision}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken }, body: '{}',
      });
      const read = async (id: string) => (await bundle.dbHandle.db.select().from(actionApprovals).where(eq(actionApprovals.id, id)))[0]!;
      const pending = await seed('pending');
      expect((await decide(pending.id, 'approve', other)).status).toBe(404);
      const concurrent = await Promise.all([decide(pending.id, 'approve'), decide(pending.id, 'approve')]);
      expect(concurrent.map((r) => r.status).sort()).toEqual([200, 400]);
      expect((await decide(pending.id, 'deny')).status).toBe(200);
      expect((await read(pending.id)).status).toBe('denied');
      expect((await decide(pending.id, 'approve')).status).toBe(400);
      const consumed = await seed('consumed', true);
      expect((await decide(consumed.id, 'approve')).status).toBe(400);
      expect((await decide(consumed.id, 'deny')).status).toBe(400);
      expect((await read(consumed.id)).status).toBe('consumed');
      const expired = await seed('approved', true);
      expect((await decide(expired.id, 'deny')).status).toBe(400);
      expect((await read(expired.id)).status).toBe('expired');
      const live = await seed('approved');
      const [revoke, consume] = await Promise.all([
        decide(live.id, 'deny'),
        bundle.dbHandle.db.update(actionApprovals).set({ status: 'consumed', consumedAt: new Date() }).where((await import('drizzle-orm')).and(eq(actionApprovals.id, live.id), eq(actionApprovals.status, 'approved'))).returning(),
      ]);
      expect(Number(revoke.status === 200) + consume.length).toBe(1);
      expect((await read(live.id)).status).toBe(revoke.status === 200 ? 'denied' : 'consumed');
    } finally { await bundle.close(); }
  });
});
