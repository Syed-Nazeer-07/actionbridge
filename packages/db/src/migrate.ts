import { createDatabase, runMigrations } from './client.js';

async function main() {
  const handle = await createDatabase();
  try {
    const applied = await runMigrations(handle);
    console.log(
      JSON.stringify({
        ok: true,
        dialect: handle.dialect,
        appliedMigrations: applied,
      })
    );
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
