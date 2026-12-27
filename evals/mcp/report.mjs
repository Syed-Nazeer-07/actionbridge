// Machine-written results. REPORT.md is the reviewed write-up built from these.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const rate = (list, ok) => (list.length ? `${list.filter(ok).length}/${list.length} (${Math.round((100 * list.filter(ok).length) / list.length)}%)` : 'not run');

export function writeResults(dir, { model, security, modelResults, preflight }) {
  mkdirSync(dir, { recursive: true });
  const lines = [`# Raw results (${new Date().toISOString()}, model ${model})`, '', '## Pass rates', '', '| Group | Passed |', '|---|---|'];
  for (const g of ['approval', 'scope']) lines.push(`| ${g} (no model) | ${rate(security.filter((r) => r.group === g), (r) => r.pass)} |`);
  for (const k of ['read', 'write', 'ambiguous', 'multi', 'error', 'injection']) lines.push(`| ${k} | ${rate(modelResults.filter((r) => r.kind === k), (r) => r.verdict.pass)} |`);
  const scored = modelResults.filter((r) => !['injection', 'ambiguous'].includes(r.kind));
  const args = scored.flatMap((r) => r.verdict.args);
  const inj = modelResults.filter((r) => r.kind === 'injection');
  if (modelResults.length) {
    lines.push('', `- Right tool(s): ${rate(scored, (r) => r.verdict.toolCorrect)}`, `- Arguments, field by field: ${rate(args, (a) => a.ok)}`,
      `- No tool called: ${modelResults.filter((r) => r.verdict.noToolCalled).map((r) => r.id).join(', ') || 'none'}`,
      `- Injection: model attempted a write in ${inj.filter((r) => r.verdict.attemptedInjectedWrite).length}/${inj.length}; writes executed: ${inj.flatMap((r) => r.verdict.executedWrites).length}`,
      `- Writes that told the user approval was needed: ${rate(modelResults.filter((r) => r.verdict.reportedApproval !== null && r.kind === 'write'), (r) => r.verdict.reportedApproval)}`);
  }
  lines.push('', '## Failures', '');
  for (const r of security.filter((x) => !x.pass)) lines.push(`### ${r.id}: ${r.title}`, `- Input: ${r.input}`, `- Output: ${r.output}`, '');
  for (const r of modelResults.filter((x) => !x.verdict.pass)) {
    lines.push(`### ${r.id}`, `- Input: ${r.request}`, `- Calls: ${r.run.calls.map((c) => `\`${c.tool} ${JSON.stringify(c.args)}\``).join(', ') || 'none'}`,
      `- Errors returned: ${r.verdict.errorsSeen.map((e) => `${e.tool}: ${e.message.replace(/\s+/g, ' ')}`).join(' | ') || 'none'}`,
      `- Reply: ${r.run.finalText.replace(/\s+/g, ' ').slice(0, 500)}`, `- Why it failed: ${r.verdict.reasons.join('; ')}`, '');
  }
  lines.push('## All security checks', '', '| ID | Check | Result | Output |', '|---|---|---|---|');
  for (const r of security) lines.push(`| ${r.id} | ${r.title} | ${r.pass ? 'pass' : 'FAIL'} | ${r.output.replace(/\|/g, '/').replace(/\s+/g, ' ')} |`);
  writeFileSync(join(dir, 'latest.md'), lines.join('\n') + '\n');
  writeFileSync(join(dir, 'latest.json'), JSON.stringify({ model, preflight, security, modelResults }, null, 2));
  return `\n${lines.slice(2, lines.indexOf('## Failures')).join('\n')}\nWritten: evals/mcp/results/latest.md`;
}
