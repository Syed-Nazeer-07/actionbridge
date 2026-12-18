import { createDatabase, runMigrations } from '@actionbridge/db';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createTestServer } from './helpers.js';

describe('Hosted operational safety', () => {
  it('requires the complete private migration ledger without applying missing DDL', async () => {
    const handle = await createDatabase('pglite://memory');
    try {
      await handle.executeRawSql('CREATE TABLE "_actionbridge_migrations" ("name" text PRIMARY KEY, "applied_at" timestamptz DEFAULT now())');
      await expect(runMigrations(handle, { requireLedger: true })).rejects.toThrow('Required database migrations have not been applied');
      const before = await handle.db.execute(sql`SELECT to_regclass('users') AS existing`);
      expect(before.rows[0]?.existing).toBeNull();
      expect((await handle.db.execute(sql`SELECT name FROM "_actionbridge_migrations"`)).rows).toHaveLength(0);
      expect(await runMigrations(handle)).toContain('0008_github_webhook_subscriptions.sql');
      expect(await runMigrations(handle, { requireLedger: true })).toEqual([]);
    } finally { await handle.close(); }
  });

  it('returns sanitized non-cacheable health failures and handles a rejected probe', async () => {
    const bundle = await createTestServer();
    try {
      bundle.dbHandle.healthCheck = async () => ({ ok: false, dialect: 'pglite', latencyMs: 10, error: 'internal-db-credential-and-host' });
      bundle.server.ctx.checkQueueHealth = async () => ({ driver: 'redis', ok: false, error: 'internal-redis-password' });
      for (const url of ['/health', '/ready']) {
        const reply = await bundle.server.app.inject({ method: 'GET', url });
        expect(reply.statusCode).toBe(503);
        expect(reply.headers['cache-control']).toBe('no-store');
        expect(reply.json().database).toEqual({ ok: false, dialect: 'pglite', latencyMs: 10 });
        expect(reply.body).not.toContain('internal-');
      }
      bundle.dbHandle.healthCheck = async () => { throw new Error('private-probe-error'); };
      bundle.server.ctx.checkQueueHealth = async () => { throw new Error('private-queue-error'); };
      const reply = await bundle.server.app.inject({ method: 'GET', url: '/health' });
      expect(reply.statusCode).toBe(503);
      expect(reply.json()).toMatchObject({ status: 'degraded', database: { ok: false }, queue: { ok: false } });
      expect(reply.body).not.toContain('private-');
    } finally { await bundle.close(); }
  });

  it('uses one bounded label for unmatched paths instead of exposing supplied path values', async () => {
    const bundle = await createTestServer();
    try {
      for(let i=0;i<10;i++) {
        const reply = await bundle.server.app.inject({ method: 'GET', url: '/unknown-path-secret-' + i });
        expect(reply.statusCode).toBe(404);
      }
      const metrics = await bundle.server.app.inject({ method: 'GET', url: '/metrics' });
      expect(metrics.headers['cache-control']).toBe('no-store');
      expect(metrics.body).not.toContain('unknown-path-secret');
      expect(metrics.body).toContain('actionbridge_http_requests_total{method="GET",route="unmatched",status="404"} 10');
    } finally { await bundle.close(); }
  });
});
