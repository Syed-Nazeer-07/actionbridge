// The AI client under test: Claude Code in print mode, allowed to use only the
// local eval server. Uses the machine's existing Claude sign-in; no API key.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SYSTEM_PROMPT =
  'You are an assistant connected to the user\'s apps through tools. Carry out the request. ' +
  'Today is Sunday 27 December 2026 and the user is in the UTC time zone. Keep the final reply short.';

function cleanEnv() {
  const env = {};
  // Drop everything inherited from a surrounding Claude session.
  for (const [k, v] of Object.entries(process.env)) if (!/^(CLAUDE|ANTHROPIC_|MCP_)/i.test(k)) env[k] = v;
  return {
    ...env,
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    ENABLE_TOOL_SEARCH: 'false', // give the model every tool up front, as most MCP clients do
  };
}

export function runClient({ request, url, token, model, timeoutMs = 180_000 }) {
  // An empty working directory so no project settings or instructions load.
  const dir = mkdtempSync(join(tmpdir(), 'ab-eval-'));
  const config = join(dir, 'mcp.json');
  writeFileSync(config, JSON.stringify({ mcpServers: { eval: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }));
  const args = [
    '-p', '--model', model, '--output-format', 'stream-json', '--verbose',
    '--strict-mcp-config', '--mcp-config', config, '--setting-sources', '',
    '--tools', '', '--allowedTools', 'mcp__eval', '--disable-slash-commands',
    '--no-session-persistence', '--max-budget-usd', '0.30', '--system-prompt', SYSTEM_PROMPT,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.CLAUDE_BIN || 'claude', args, { cwd: dir, env: cleanEnv(), windowsHide: true });
    const out = { calls: [], finalText: '', costUsd: 0, usage: null, toolCount: 0, error: null };
    let buffer = '';
    let stderr = '';
    let isolationFailure = null;
    const timer = setTimeout(() => { out.error = 'timeout'; child.kill(); }, timeoutMs);
    const handle = (event) => {
      if (event.type === 'system' && event.subtype === 'init') {
        const servers = (event.mcp_servers ?? []).map((s) => s.name);
        const foreign = (event.tools ?? []).filter((t) => !t.startsWith('mcp__eval__'));
        out.toolCount = (event.tools ?? []).length;
        // Stop before the first model turn if anything but the eval server is attached.
        if (servers.join() !== 'eval' || foreign.length || !out.toolCount) {
          isolationFailure = `unexpected client setup: servers=[${servers}] foreignTools=${foreign.length} tools=${out.toolCount}`;
          child.kill();
        }
      } else if (event.type === 'assistant') {
        for (const block of event.message?.content ?? []) {
          if (block.type === 'tool_use') out.calls.push({ id: block.id, tool: block.name.replace('mcp__eval__', ''), args: block.input, result: null, isError: false });
        }
      } else if (event.type === 'user') {
        for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
          if (block.type !== 'tool_result') continue;
          const call = out.calls.find((c) => c.id === block.tool_use_id);
          if (!call) continue;
          call.isError = Boolean(block.is_error);
          call.result = (typeof block.content === 'string' ? block.content : (block.content ?? []).map((c) => c.text ?? '').join('')).slice(0, 4000);
        }
      } else if (event.type === 'result') {
        out.finalText = event.result ?? '';
        out.costUsd = event.total_cost_usd ?? 0;
        out.usage = event.usage ?? null;
        if (event.is_error) out.error = event.subtype ?? 'error';
        if (event.is_error && event.result) out.error += `: ${String(event.result).slice(0, 300)}`;
      }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) { if (line.trim().startsWith('{')) { try { handle(JSON.parse(line)); } catch { /* partial or non-JSON */ } } }
    });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      rmSync(dir, { recursive: true, force: true });
      if (isolationFailure) return reject(new Error(isolationFailure));
      if (code !== 0 && !out.error) out.error = `exit ${code}: ${stderr.slice(0, 300)}`;
      resolve(out);
    });
    child.stdin.end(request);
  });
}
