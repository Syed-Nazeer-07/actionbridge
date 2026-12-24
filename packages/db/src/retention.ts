import { and, eq, inArray, lt, type SQL } from 'drizzle-orm';
import type { AppDatabase } from './client.js';
import { sessions, oauthStates, idempotencyKeys } from './schema.js';

/** Returns batch sizes only. Never read payloads or touch uncertain operations. */
export async function cleanupExpired(db: AppDatabase, apply = false, limit = 500) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('Invalid batch size');
  const cutoff = new Date();
  return db.transaction(async tx => {
    async function batch(table: typeof sessions | typeof oauthStates | typeof idempotencyKeys, condition?: SQL) {
      const eligible = and(lt(table.expiresAt, cutoff), condition);
      const rows = await tx.select({id: table.id}).from(table).where(eligible)
        .orderBy(table.expiresAt, table.id).limit(limit);
      if (!apply || !rows.length) return rows.length;
      const removed = await tx.delete(table).where(and(eligible, inArray(table.id, rows.map(r => r.id))))
        .returning({id: table.id});
      return removed.length;
    }
    return {
      sessions: await batch(sessions),
      oauthStates: await batch(oauthStates),
      completedReplays: await batch(idempotencyKeys, eq(idempotencyKeys.responseStatus, 200)),
    };
  });
}
