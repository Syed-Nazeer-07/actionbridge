// Build-time optimization only: compile the API module graph without starting
// the HTTP server, opening a database, or importing the worker entry point.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as nodeModule from 'node:module';

const cacheDir = fileURLToPath(new URL('../apps/api/dist/.hosted-compile-cache/', import.meta.url));
const marker = fileURLToPath(new URL('../apps/api/dist/.hosted-compile-cache/prepared.json', import.meta.url));
const entry = new URL('../apps/api/dist/app.js', import.meta.url).href;
const childSource = 'await import(' + JSON.stringify(entry) + ');';
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'TMP', 'TEMP', 'TMPDIR'].includes(name.toUpperCase())
  )
);
baseEnv.NODE_ENV = 'production';

function measure(env) {
  const started = performance.now();
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', childSource], {
    env: { ...baseEnv, ...env },
    encoding: 'utf8',
    timeout: 60_000,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  if (child.error || child.status !== 0) return null;
  return Math.round(performance.now() - started);
}
const average = values => Math.round(values.reduce((sum, n) => sum + n, 0) / values.length);

if (existsSync(cacheDir)) rmSync(cacheDir, { recursive: true, force: true });
if (typeof nodeModule.enableCompileCache !== 'function' || process.env.NODE_DISABLE_COMPILE_CACHE === '1') {
  console.info('Hosted compile cache unavailable or explicitly disabled; using normal startup.');
} else {
  mkdirSync(cacheDir, { recursive: true });
  const coldEnv = { NODE_DISABLE_COMPILE_CACHE: '1' };
  const warmEnv = { NODE_COMPILE_CACHE: cacheDir, NODE_COMPILE_CACHE_PORTABLE: '1' };
  // Separate processes, same module graph, no production credentials. The
  // preparation run writes the cache at exit; its duration is not a warm sample.
  const cold = [measure(coldEnv), measure(coldEnv)];
  const prepared = measure(warmEnv);
  const warm = prepared === null ? [null, null] : [measure(warmEnv), measure(warmEnv)];
  if ([...cold, ...warm].some(n => n === null)) {
    rmSync(cacheDir, { recursive: true, force: true });
    console.warn('Hosted import benchmark could not complete; using normal startup.');
  } else {
    const coldMs = average(cold);
    const warmMs = average(warm);
    // Do not ship a cache if the measured benefit is too small to distinguish
    // from noise. Normal module loading remains the fallback on any host.
    const enabled = warmMs <= coldMs * 0.9;
    console.info('HOSTED_IMPORT_BENCHMARK', JSON.stringify({ cold, warm, coldMs, warmMs, enabled }));
    if (enabled) {
      writeFileSync(marker, JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch }));
    } else {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  }
}
