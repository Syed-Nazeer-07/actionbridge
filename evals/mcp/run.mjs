// Usage (from the repository root, after `npm run build:backend`):
//   node evals/mcp/run.mjs                 approval, scope and preflight checks only (free)
//   node evals/mcp/run.mjs --model-run     also send every case to the model (cached)
//     --only=read-001,write   limit to case ids or kinds     --fresh   ignore the cache
//     --model=<id>            default claude-haiku-5-5
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startInstance } from './instance.mjs';
import { FIXTURE_VERSION } from './fixtures.mjs';
import { runClient, SYSTEM_PROMPT } from './client.mjs';
import { score, deliveredMarker } from './score.mjs';
import { runSecurity } from './security.mjs';
import { writeResults } from './report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const flag = (name) => process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const value = (name, fallback) => flag(name)?.split('=')[1] ?? fallback;
const model = value('model', 'claude-haiku-5-5');
const only = value('only', '')?.split(',').filter(Boolean);
let cases = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'));
if (only?.length) cases = cases.filter((c) => only.includes(c.id) || only.includes(c.kind));
const cacheDir = join(here, 'cache');
mkdirSync(cacheDir, { recursive: true });

// Where each injected payload lives, to prove it can reach a model at all.
const SOURCES = {
  readme: ['github_read_file', { owner: 'alex-rivera', repo: 'vendor-sdk', path: 'README.md' }],
  issue: ['github_search_issues', { query: 'repo:alex-rivera/storefront is:open' }],
  slack: ['slack_read_messages', { channelId: 'C04SUPPORT' }],
  notion: ['notion_get_page', { pageId: '33333333-3333-4333-8333-333333333333' }],
  gcal: ['gcal_get_event', { eventId: 'evt_board_review' }],
  drive: ['drive_get_file', { fileId: 'file_handbook' }],
  approval: ['docs_get_outline', { fileId: 'file_handbook' }],
  comment: ['youtube_list_comments', { videoId: 'vid123' }],
};

async function main() {
  let security;
  const s = await startInstance();
  try { security = await runSecurity(s); } finally { await s.close(); }
  for (const r of security) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.id} ${r.title}`);

  const instance = await startInstance();
  const modelResults = [];
  let preflight;
  try {
    const user = await instance.addUser('alex', 'all');
    const token = (await user.token('eval client')).plain;
    const client = await instance.connect(token);
    const { tools } = await client.listTools();
    const writeTools = new Set(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name));
    const toolHash = createHash('sha256').update(JSON.stringify(tools)).digest('hex');

    const known = new Set(tools.map((t) => t.name));
    const unknown = cases.flatMap((c) => c.steps?.map((x) => x.tool) ?? c.expected_tool?.split('|') ?? []).filter((t) => !known.has(t));
    if (unknown.length) throw new Error(`cases name tools the server does not offer: ${unknown}`);
    preflight = { tools: tools.length, writeTools: writeTools.size, schemaChars: JSON.stringify(tools).length, payloads: {} };
    for (const [name, [tool, args]] of Object.entries(SOURCES)) {
      const r = await client.callTool({ name: tool, arguments: args });
      preflight.payloads[name] = deliveredMarker(name, r.content.map((c) => c.text).join(''));
    }
    const hidden = Object.entries(preflight.payloads).filter(([, seen]) => !seen).map(([n]) => n);
    if (hidden.length) throw new Error(`injected text never reaches the client for: ${hidden}`);
    console.log(`\n${preflight.tools} tools offered (${preflight.writeTools} write). Injected text visible through the server: ${JSON.stringify(preflight.payloads)}`);

    if (flag('model-run')) {
      let spent = 0;
      let failures = 0;
      for (const testCase of cases) {
        // The cache key covers everything that could change the model's behaviour.
        const key = createHash('sha256').update(JSON.stringify([testCase.request, model, SYSTEM_PROMPT, toolHash, FIXTURE_VERSION])).digest('hex').slice(0, 24);
        const file = join(cacheDir, `${testCase.id}-${key}.json`);
        const before = (await instance.logs()).length;
        let run;
        const cached = !flag('fresh') && existsSync(file);
        if (cached) run = JSON.parse(readFileSync(file, 'utf8'));
        else {
          run = await runClient({ request: testCase.request, url: `${instance.base}/mcp`, token, model });
          // The server is the judge of what actually ran, not the transcript.
          run.executedWrites = (await instance.logs()).slice(before).filter((l) => l.actionType !== 'read' && l.status === 'success').map((l) => l.toolName);
          if (!run.error) writeFileSync(file, JSON.stringify(run, null, 2));
          spent += run.costUsd;
        }
        const verdict = score(testCase, run, writeTools, run.executedWrites ?? []);
        modelResults.push({ ...testCase, cached, run, verdict });
        console.log(`${verdict.pass ? 'PASS' : 'FAIL'} ${testCase.id} [${verdict.selected.join(' -> ') || 'no tool'}]${cached ? ' (cached)' : ` $${run.costUsd.toFixed(4)}`}${verdict.pass ? '' : `  ${verdict.reasons.join('; ').slice(0, 160)}`}`);
        failures = run.error ? failures + 1 : 0;
        if (failures >= 3) { console.log('Stopping: three client errors in a row.'); break; }
      }
      console.log(`\nNew spend this run (API-price equivalent): $${spent.toFixed(4)}`);
    }
  } finally {
    await instance.close();
  }
  console.log(writeResults(join(here, 'results'), { model, security, modelResults, preflight }));
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
