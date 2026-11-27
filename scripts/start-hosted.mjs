// Free portfolio hosting: one API process and one worker share a sleeping web instance.
// Never use this topology for an always-on production service.
import { spawn } from 'node:child_process';
import { Pool } from 'pg';

const required = ['DATABASE_URL', 'ENCRYPTION_MASTER_KEYS', 'REDIS_URL', 'APP_BASE_URL'];
for (const key of required) {
  if (!process.env[key]?.trim()) {
    console.error('Missing required hosted environment variable: ' + key);
    process.exit(1);
  }
}
const url = new URL(process.env.DATABASE_URL);
if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Hosted mode requires PostgreSQL.');
url.searchParams.set('sslmode', 'verify-full');
process.env.DATABASE_URL = url.toString();
process.env.PGOPTIONS = '-c search_path=actionbridge,pg_catalog';
process.env.NODE_ENV = 'production';
process.env.QUEUE_DRIVER = 'redis';
process.env.HOST = '0.0.0.0';
if (process.env.RENDER_EXTERNAL_URL) process.env.API_BASE_URL = process.env.RENDER_EXTERNAL_URL;

// Verify that the remote session actually uses the private application schema.
// Refuse to start if a connection pooler ignores the search_path configuration.
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
try {
  const { rows } = await pool.query("select current_schema() as schema, to_regclass('actionbridge._actionbridge_migrations') is not null as migrated");
  if (rows[0]?.schema !== 'actionbridge' || !rows[0]?.migrated) throw new Error('Private schema preflight failed.');
} catch {
  console.error('PostgreSQL private-schema or TLS preflight failed. Check hosted DATABASE_URL and connection settings.');
  process.exitCode = 1;
} finally {
  await pool.end();
}
if (process.exitCode) process.exit(process.exitCode);

const children = [];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => { for (const child of children) if (child.exitCode === null) child.kill('SIGKILL'); process.exit(code); }, 8000).unref();
  if (children.every(child => child.exitCode !== null)) process.exit(code);
}
function launch(file) {
  const child = spawn(process.execPath, [file], { stdio: 'inherit', env: process.env });
  children.push(child);
  child.on('error', () => stop(1));
  child.on('exit', code => {
    if (!stopping) stop(code || 1);
    else if (children.every(c => c.exitCode !== null || c.signalCode !== null)) process.exit(0);
  });
  return child;
}
process.on('SIGTERM', () => stop());
process.on('SIGINT', () => stop());
launch('apps/api/dist/index.js');
const deadline = Date.now() + 60000;
let ready = false;
while (!stopping && Date.now() < deadline) {
  try {
    const result = await fetch('http://127.0.0.1:' + (process.env.PORT || '4000') + '/health', { signal: AbortSignal.timeout(1500) });
    if (result.ok) { ready = true; break; }
  } catch { /* API still starting */ }
  await new Promise(resolve => setTimeout(resolve, 1000));
}
if (!ready || stopping) stop(1);
else launch('apps/worker/dist/index.js');
