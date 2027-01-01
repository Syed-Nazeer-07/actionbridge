import { cleanupExpired, createDatabase, historyDays, verifyMigrations } from '@actionbridge/db';

const args = process.argv.slice(2);
if (!process.env.DATABASE_URL || args.some(arg => arg !== '--apply')) {
  throw new Error('Set DATABASE_URL and run node scripts/retention.mjs [--apply]');
}
const db = await createDatabase(process.env.DATABASE_URL);
try {
  await verifyMigrations(db);
  const apply = args.includes('--apply');
  console.log(JSON.stringify({ apply, batch: await cleanupExpired(db.db, apply, 500, historyDays(process.env)) }));
} finally {
  await db.close();
}
