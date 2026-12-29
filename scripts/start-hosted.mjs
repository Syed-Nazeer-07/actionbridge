// Free hosting runs the HTTP API and workflow worker in one web service.
import { fork } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const started = performance.now();
const required = ['DATABASE_URL', 'ENCRYPTION_MASTER_KEYS', 'REDIS_URL', 'APP_BASE_URL'];
for (const key of required) {
  if (!process.env[key]?.trim()) {
    console.error('Missing required hosted environment variable: ' + key);
    process.exit(1);
  }
}

const url = new URL(process.env.DATABASE_URL);
if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Hosted mode requires PostgreSQL.');
if (url.port === '6543') throw new Error('Hosted mode requires a session pooler (port 5432), not transaction pooling.');
url.searchParams.set('sslmode', 'verify-full');
// Supavisor can ignore startup options. Each actual connection sets and checks its private schema.
delete process.env.PGOPTIONS;
url.searchParams.delete('options');

if (/^(?:db\.[a-z0-9]+\.supabase\.co|aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com)$/.test(url.hostname)) {
  const caPath = fileURLToPath(new URL('./certs/supabase-root-2021.crt', import.meta.url));
  const certificate = new X509Certificate(readFileSync(caPath));
  const now = Date.now();
  if (certificate.fingerprint256 !== '80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA' ||
      !certificate.ca || now < Date.parse(certificate.validFrom) || now >= Date.parse(certificate.validTo)) {
    throw new Error('Unexpected Supabase database CA; refusing unverified TLS.');
  }
  url.searchParams.set('sslrootcert', caPath);
}

process.env.DATABASE_URL = url.toString();
process.env.ACTIONBRIDGE_PRIVATE_SCHEMA = '1';
process.env.NODE_ENV = 'production';
process.env.QUEUE_DRIVER = 'redis';
process.env.HOST = '0.0.0.0';
if (process.env.RENDER_EXTERNAL_URL) process.env.API_BASE_URL = process.env.RENDER_EXTERNAL_URL;

// Only use a build-prepared cache when its benchmark justified the cost.
const cacheDir = fileURLToPath(new URL('../apps/api/dist/.hosted-compile-cache/', import.meta.url));
if (!process.env.NODE_COMPILE_CACHE && process.env.NODE_DISABLE_COMPILE_CACHE !== '1') {
  try {
    const prepared = JSON.parse(readFileSync(new URL('../apps/api/dist/.hosted-compile-cache/prepared.json', import.meta.url), 'utf8'));
    if (prepared.node === process.version && prepared.platform === process.platform && prepared.arch === process.arch) {
      process.env.NODE_COMPILE_CACHE = cacheDir;
      process.env.NODE_COMPILE_CACHE_PORTABLE = '1';
      console.info('Using build-prepared Node compile cache.');
    }
  } catch {
    // Missing, unreadable or incompatible cache: Node loads modules normally.
  }
}

let apiChild = null;
let workerChild = null;
let workerRestarts = 0;
let consecutiveWorkerFailures = 0;
let workerStartedAt = 0;
let workerRestartTimer = null;
let stopping = false;
let stopCode = 0;
let deadline;

function isFinished(child) {
  return !child || child.exitCode !== null || child.signalCode !== null;
}

function activeChildren() {
  return [apiChild, workerChild].filter((child) => child && !isFinished(child));
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  stopCode = code;
  clearTimeout(deadline);
  clearTimeout(workerRestartTimer);
  workerRestartTimer = null;
  for (const child of activeChildren()) child.kill('SIGTERM');
  if (activeChildren().length === 0) process.exit(stopCode);
  setTimeout(() => {
    for (const child of activeChildren()) child.kill('SIGKILL');
    process.exit(stopCode);
  }, 8000).unref();
}

function spawnWorker() {
  if (stopping) return;
  workerStartedAt = Date.now();
  const child = fork('apps/worker/dist/index.js', {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    env: {
      ...process.env,
      ACTIONBRIDGE_HOSTED_WORKER: '1',
      ACTIONBRIDGE_WORKER_RESTARTS: String(workerRestarts),
    },
  });
  workerChild = child;

  child.on('message', (message) => {
    if (message === 'actionbridge-worker-ready') {
      console.info('Hosted worker ready.', {
        startupMs: Math.round(performance.now() - started),
        restarts: workerRestarts,
      });
    }
  });

  child.on('error', () => {
    if (stopping) return;
    scheduleWorkerRestart('error');
  });

  child.on('exit', (code, signal) => {
    if (workerChild === child) workerChild = null;
    if (stopping) {
      if (activeChildren().length === 0) process.exit(stopCode);
      return;
    }
    scheduleWorkerRestart(`exit (${signal ?? code ?? 'unknown'})`);
  });
}

function scheduleWorkerRestart(reason) {
  if (stopping || workerRestartTimer) return;
  const uptimeMs = Date.now() - workerStartedAt;
  if (uptimeMs >= 60_000) {
    consecutiveWorkerFailures = 0;
  } else {
    consecutiveWorkerFailures += 1;
  }
  workerRestarts += 1;
  const delayMs = Math.min(30_000, 1000 * 2 ** Math.min(consecutiveWorkerFailures, 5));
  console.warn('Hosted worker exited; scheduling automatic restart.', {
    reason,
    uptimeMs,
    workerRestarts,
    consecutiveWorkerFailures,
    delayMs,
  });
  workerRestartTimer = setTimeout(() => {
    workerRestartTimer = null;
    spawnWorker();
  }, delayMs);
}

process.on('SIGTERM', () => stop());
process.on('SIGINT', () => stop());

deadline = setTimeout(() => {
  console.error('Hosted API did not become ready in 60 seconds.');
  stop(1);
}, 60_000);

apiChild = fork('apps/api/dist/index.js', { stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
apiChild.on('error', () => stop(1));
apiChild.on('exit', (code) => {
  if (!stopping) stop(code || 1);
  else if (activeChildren().length === 0) process.exit(stopCode);
});
apiChild.on('message', (message) => {
  if (message !== 'actionbridge-api-ready' || stopping || workerChild || workerRestartTimer) return;
  clearTimeout(deadline);
  console.info('Hosted API available; starting workflow worker.', { startupMs: Math.round(performance.now() - started) });
  spawnWorker();
});
