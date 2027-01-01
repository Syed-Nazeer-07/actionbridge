import { and, eq, inArray, lt, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { AppDatabase } from './client.js';
import { sessions, oauthStates, idempotencyKeys, actionApprovals, executionLogs } from './schema.js';

/** How long activity records and approvals are kept. ACTIVITY_RETENTION_DAYS=0 keeps them for ever. */
export function historyDays(env: NodeJS.ProcessEnv): number {
  const value = env.ACTIVITY_RETENTION_DAYS?.trim();
  if (!value) return 90;
  const days = Number(value);
  // A mistyped value must not shorten history, so it keeps everything.
  return Number.isInteger(days) && days > 0 ? days : 0;
}

/**
 * Returns batch sizes only. Never read payloads or touch uncertain operations.
 * With `keepDays` above 0, also removes activity records and approvals older than that.
 */
export async function cleanupExpired(db: AppDatabase, apply = false, limit = 500, keepDays = 0) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('Invalid batch size');
  const cutoff = new Date();
  return db.transaction(async tx => {
    type Table = typeof sessions | typeof oauthStates | typeof idempotencyKeys | typeof actionApprovals | typeof executionLogs;
    async function batch(table: Table, condition?: SQL, column: PgColumn = (table as typeof sessions).expiresAt, before = cutoff) {
      const eligible = and(lt(column, before), condition);
      const rows = await tx.select({id: table.id}).from(table).where(eligible)
        .orderBy(column, table.id).limit(limit);
      if (!apply || !rows.length) return rows.length;
      const removed = await tx.delete(table).where(and(eligible, inArray(table.id, rows.map(r => r.id))))
        .returning({id: table.id});
      return removed.length;
    }
    const old = keepDays > 0 ? new Date(cutoff.getTime() - keepDays * 24 * 60 * 60_000) : null;
    return {
      // An approval that expired this long ago is long since decided.
      approvals: old ? await batch(actionApprovals, undefined, actionApprovals.expiresAt, old) : 0,
      activity: old ? await batch(executionLogs, undefined, executionLogs.createdAt, old) : 0,
      sessions: await batch(sessions),
      oauthStates: await batch(oauthStates),
      completedReplays: await batch(idempotencyKeys, eq(idempotencyKeys.responseStatus, 200)),
    };
  });
}
