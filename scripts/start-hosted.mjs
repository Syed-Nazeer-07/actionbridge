// Free portfolio hosting: one API process and one worker share a sleeping web instance.
// Never use this topology for an always-on production service.
import { spawn } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
// Supabase operates its own private root CA; standard Node roots do not include it.
// Download only from the published Supabase certificate distribution endpoint via
// verified HTTPS. Never trust a certificate obtained from the PostgreSQL peer.
if (/^(?:db\.[a-z0-9]+\.supabase\.co|aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com)$/.test(url.hostname)) {
  try {
    const response = await fetch('https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt', {
      redirect: 'error', signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error('CA download failed');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 16000) throw new Error('Unexpected CA size');
    const certificate = new X509Certificate(bytes);
    if (!certificate.ca || !certificate.subject.includes('CN=Supabase Root 2021 CA') ||
        !certificate.checkIssued(certificate) || !certificate.verify(certificate.publicKey) ||
        Date.now() < Date.parse(certificate.validFrom) || Date.now() > Date.parse(certificate.validTo)) {
      throw new Error('Unexpected Supabase CA');
    }
    const caPath = join(mkdtempSync(join(tmpdir(), 'actionbridge-ca-')), 'supabase-root.crt');
    writeFileSync(caPath, certificate.toString(), { mode: 0o600 });
    url.searchParams.set('sslrootcert', caPath);
    console.info('Supabase Root 2021 CA loaded from certificate distribution endpoint.');
  } catch {
    console.error('Supabase CA initialization failed; refusing unverified database TLS.');
    process.exit(1);
  }
}
process.env.DATABASE_URL = url.toString();
// Supavisor session pooling can ignore startup options. Initialize each real session explicitly.
delete process.env.PGOPTIONS;
url.searchParams.delete('options');
if (url.port === '6543') throw new Error('Hosted mode requires a session pooler (port 5432), not transaction pooling.');
process.env.DATABASE_URL = url.toString();
process.env.ACTIONBRIDGE_PRIVATE_SCHEMA = '1';
process.env.NODE_ENV = 'production';
process.env.QUEUE_DRIVER = 'redis';
process.env.HOST = '0.0.0.0';
if (process.env.RENDER_EXTERNAL_URL) process.env.API_BASE_URL = process.env.RENDER_EXTERNAL_URL;

// Verify that the remote session actually uses the private application schema.
// Refuse to start if a connection pooler ignores the search_path configuration.
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10000 });
try {
  const client = await pool.connect();
  try {
    await client.query('SET search_path TO actionbridge, pg_catalog');
    const { rows } = await client.query("select current_schema() as schema, to_regclass('actionbridge._actionbridge_migrations') is not null as migrated");
    if (rows[0]?.schema !== 'actionbridge' || !rows[0]?.migrated) throw Object.assign(new Error('Private schema preflight failed'), { code: 'AB_SCHEMA' });
    console.info('PostgreSQL TLS connection and private schema verified.');
  } finally { client.release(); }
} catch (error) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,50}$/.test(error.code) ? error.code : 'UNKNOWN';
  console.error('PostgreSQL hosted preflight failed [' + code + ']. No credentials logged.');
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
