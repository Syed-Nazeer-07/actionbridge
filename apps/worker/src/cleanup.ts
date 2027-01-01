import { cleanupExpired, historyDays, type AppDatabase } from '@actionbridge/db';
import type { Logger } from 'pino';

const DAY = 24 * 60 * 60_000;

/**
 * Removes records that have already expired: sessions, OAuth states and
 * successful replay entries, plus activity and approvals past their retention.
 * Runs soon after start, because a sleeping host may never stay up for a full
 * day, then daily. RETENTION_CLEANUP=off turns it off.
 */
export function scheduleCleanup(db: AppDatabase, logger: Logger, env: NodeJS.ProcessEnv = process.env, delayMs = 2 * 60_000) {
  if (env.RETENTION_CLEANUP === 'off') return () => {};
  const run = () => void cleanOnce(db, 20, historyDays(env))
    .then((removed) => { if (removed) logger.info({ removed }, 'Removed expired records'); })
    .catch(() => logger.warn('Expired record cleanup deferred'));
  const first = setTimeout(run, delayMs);
  const daily = setInterval(run, DAY);
  first.unref();
  daily.unref();
  return () => { clearTimeout(first); clearInterval(daily); };
}

export async function cleanOnce(db: AppDatabase, batches = 20, keepDays = 0): Promise<number> {
  let total = 0;
  for (let i = 0; i < batches; i++) {
    const removed = Object.values(await cleanupExpired(db, true, 500, keepDays)).reduce((sum, count) => sum + count, 0);
    total += removed;
    if (!removed) break;
  }
  return total;
}
