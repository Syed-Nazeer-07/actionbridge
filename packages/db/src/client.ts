import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { Pool } from 'pg';
import * as schema from './schema.js';

export type AppDatabase = NodePgDatabase<typeof schema>;

export interface DatabaseHandle {
  db: AppDatabase;
  dialect: 'postgres' | 'pglite';
  healthCheck: () => Promise<{ ok: boolean; dialect: 'postgres' | 'pglite'; latencyMs: number; error?: string }>;
  close: () => Promise<void>;
  executeRawSql: (sqlText: string) => Promise<void>;
}

export async function createDatabase(
  databaseUrl: string = process.env.DATABASE_URL ?? 'pglite://./data/actionbridge-pg'
): Promise<DatabaseHandle> {
  if (databaseUrl.startsWith('pglite://')) {
    const target = databaseUrl.slice('pglite://'.length);
    let client: PGlite;
    if (target === 'memory' || target === ':memory:') {
      client = new PGlite();
    } else {
      const resolvedDir = path.resolve(target);
      mkdirSync(resolvedDir, { recursive: true });
      client = new PGlite(resolvedDir);
    }
    await client.waitReady;
    const db = drizzlePglite(client, { schema }) as unknown as AppDatabase;

    return {
      db,
      dialect: 'pglite',
      executeRawSql: async (sqlText: string) => {
        await client.exec(sqlText);
      },
      healthCheck: async () => {
        const started = Date.now();
        try {
          await db.execute(sql`SELECT 1`);
          return { ok: true, dialect: 'pglite', latencyMs: Date.now() - started };
        } catch (err) {
          return {
            ok: false,
            dialect: 'pglite',
            latencyMs: Date.now() - started,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      },
      close: async () => {
        await client.close();
      },
    };
  }

  const privateSchema = process.env.ACTIONBRIDGE_PRIVATE_SCHEMA === '1';
  const pool = new Pool({
    connectionString: databaseUrl,
    max: privateSchema ? 5 : 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: privateSchema ? 10_000 : 5_000,
    ...(privateSchema ? {
      // Session-mode poolers retain this setting until the connection closes.
      // pg awaits onConnect before exposing the client to queries.
      onConnect: async (client: import('pg').ClientBase) => {
        await client.query('SET search_path TO actionbridge, pg_catalog');
        const result = await client.query('SELECT current_schema() AS schema');
        if (result.rows[0]?.schema !== 'actionbridge') throw new Error('Private application schema unavailable');
      },
    } : {}),
  });
  pool.on('error', () => console.error('Idle PostgreSQL connection failed; pool will reconnect.'));

  const db = drizzlePg(pool, { schema });

  return {
    db,
    dialect: 'postgres',
    executeRawSql: async (sqlText: string) => {
      await pool.query(sqlText);
    },
    healthCheck: async () => {
      const started = Date.now();
      try {
        await pool.query('SELECT 1');
        return { ok: true, dialect: 'postgres', latencyMs: Date.now() - started };
      } catch (err) {
        return {
          ok: false,
          dialect: 'postgres',
          latencyMs: Date.now() - started,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    close: async () => {
      await pool.end();
    },
  };
}

export async function runMigrations(handle: DatabaseHandle): Promise<string[]> {
  await handle.executeRawSql(`
    CREATE TABLE IF NOT EXISTS "_actionbridge_migrations" (
      "name" text PRIMARY KEY NOT NULL,
      "applied_at" timestamptz DEFAULT now() NOT NULL
    );
  `);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const drizzleDir = path.resolve(here, '..', 'drizzle');
  const files = readdirSync(drizzleDir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  const applied: string[] = [];

  const existingRows = await handle.db.execute(
    sql`SELECT "name" FROM "_actionbridge_migrations"`
  );
  const alreadyApplied = new Set(
    ((existingRows as unknown as { rows?: Array<{ name: string }> }).rows ?? []).map((r) => r.name)
  );

  for (const file of files) {
    if (alreadyApplied.has(file)) continue;
    const sqlContent = readFileSync(path.join(drizzleDir, file), 'utf8');
    await handle.executeRawSql(sqlContent);
    await handle.db.execute(
      sql`INSERT INTO "_actionbridge_migrations" ("name") VALUES (${file}) ON CONFLICT ("name") DO NOTHING`
    );
    applied.push(file);
  }

  return applied;
}
