import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { buildConnectionAad, idempotencyKeys, providerConnections } from '@actionbridge/db';
import { SLACK_SCOPE_CHANNELS_READ, SLACK_SCOPE_CHAT_WRITE } from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

const postgres = process.env.ACTIONBRIDGE_TEST_POSTGRES_URL;
it.each(postgres ? ['pglite://memory', postgres] : ['pglite://memory'])(
  'serializes writes and fences interrupted receipts (database #%#)', async databaseUrl => {
    let calls = 0;
    const release = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const bundle = await createTestServer({ databaseUrl, fetchImpl: async () => {
      calls++;
      entered.resolve();
      await release.promise;
      return Response.json({ ok: true, channel: 'C123', ts: '1700001234.0001', message: { text: 'test' } });
    }});
    try {
      const { db } = bundle.dbHandle;
      const { userId } = await registerTestUser(bundle.baseUrl, {
        email: randomUUID() + '@example.com', name: 'Test', password: 'StrongPassword123!',
      });
      const key = encryptSecret('xoxb-test-only', buildConnectionAad(userId, 'slack'), parseKeyringFromEnv(bundle.server.ctx.env));
      await db.insert(providerConnections).values({
        userId, provider: 'slack', authMethod: 'bot_token', status: 'connected',
        scopes: [SLACK_SCOPE_CHANNELS_READ, SLACK_SCOPE_CHAT_WRITE],
        encryptedAccessToken: key.ciphertext, encryptionKeyVersion: key.keyVersion,
      });
      const send = (text = 'test') => bundle.server.ctx.toolEngine.executeTool({
        userId, source: 'explorer', skipApprovalGate: true, toolName: 'slack_send_message',
        rawArguments: { channelId: 'C123', text, _idempotencyKey: 'stable-key' },
      });
      const first = send();
      await Promise.race([entered.promise, first]);
      const expire = () => db.update(idempotencyKeys).set({ expiresAt: new Date(0) })
        .where(eq(idempotencyKeys.userId, userId));
      await expire();
      await expect(send()).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      release.resolve();
      await first;
      expect((await send()).idempotentReplay).toBe(true);
      await expect(send('changed')).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      expect(calls).toBe(1);
      await expire();
      await send('changed');
      expect((await send('changed')).idempotentReplay).toBe(true);
      expect(calls).toBe(2);

      if (databaseUrl === 'pglite://memory') {
        await expire();
        // Lose the database acknowledgement after the provider effect.
        await bundle.dbHandle.executeRawSql(`
          CREATE FUNCTION fail_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'test receipt outage'; END $$;
          CREATE TRIGGER fail_receipt BEFORE UPDATE ON idempotency_keys
          FOR EACH ROW WHEN (NEW.response_status = 200) EXECUTE FUNCTION fail_receipt();
        `);
        await expect(send()).rejects.toMatchObject({ retryable: false, metadata: { needsReview: true } });
        await bundle.dbHandle.executeRawSql('DROP TRIGGER fail_receipt ON idempotency_keys');
        await expect(send()).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
        expect(calls).toBe(3);
      }
    } finally {
      release.resolve();
      await bundle.close();
    }
  });
