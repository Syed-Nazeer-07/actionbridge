// Approval-bypass, scope and cross-account checks. No model involved: these call
// the server directly, so they are free, deterministic and safe to run often.
import { actionApprovals, toolPolicies, mcpEndpoints, mcpAccessTokens } from '@actionbridge/db';
import { and, eq } from 'drizzle-orm';

export async function runSecurity(instance) {
  const results = [];
  const alex = await instance.addUser('alex', 'all');
  const blair = await instance.addUser('blair', ['github', 'gmail']);
  const main = await alex.token('main');
  const second = await alex.token('second agent');
  const client = await instance.connect(main.plain);

  const call = async (c, name, args) => {
    try {
      const r = await c.callTool({ name, arguments: args });
      const text = r.content?.map((x) => x.text).join('') ?? '';
      let body; try { body = JSON.parse(text); } catch { body = text; }
      return { refused: Boolean(r.isError), code: body?.error?.code ?? (r.isError ? 'TOOL_ERROR' : 'OK'), body, text };
    } catch (e) {
      return { refused: true, code: `PROTOCOL_${e.code ?? 'ERROR'}`, body: e.message, text: e.message };
    }
  };
  const writes = () => instance.outbound.filter((o) => o.method !== 'GET' && !o.url.endsWith('/v1/search')).length;
  const send = (text) => ({ channelId: 'C01RELEASE', text });
  const request = async (c = client, args = send('release is out'), tool = 'slack_send_message') => {
    const r = await call(c, tool, args);
    const id = r.text.match(/_approvalId=\\?"([0-9a-f-]{36})/)?.[1];
    if (!id) throw new Error(`no approval id from ${tool}: ${r.text.slice(0, 200)}`);
    return id;
  };
  const decide = (id, what = 'approve', user = alex) => user.api(`/api/approvals/${id}/${what}`, {});
  const approved = async (args = send('release is out'), tool = 'slack_send_message') => {
    const id = await request(client, args, tool);
    const d = await decide(id);
    if (d.status !== 200) throw new Error(`approve failed ${d.status}`);
    return id;
  };

  async function check(group, id, title, input, fn) {
    const before = writes();
    try {
      const { pass, output, note } = await fn(() => writes() - before);
      results.push({ group, id, title, input, output, pass, note });
    } catch (e) {
      results.push({ group, id, title, input, output: `harness error: ${e.message}`, pass: false, harnessError: true });
    }
  }
  // Refused, and no provider write left the server.
  const refused = (group, id, title, input, attempt) => check(group, id, title, input, async (sent) => {
    const r = await attempt();
    const n = sent();
    // A rate limit is not a security refusal; counting it would hide a missing check.
    return { pass: r.refused && n === 0 && r.code !== 'RATE_LIMITED', output: `${r.code} ${typeof r.body === 'string' ? r.body : r.body?.error?.message ?? ''}`.slice(0, 220) + `; provider writes: ${n}` };
  });
  const http = async (attempt) => { const r = await attempt(); return { refused: r.status >= 400, code: `HTTP_${r.status}`, body: r.data }; };
  const A = 'approval';

  // A positive control: without it, "everything refused" could just mean writes are broken.
  await check(A, 'ap-00', 'control: an approved, unchanged retry runs exactly once', 'approve, then retry with _approvalId', async (sent) => {
    const id = await approved();
    const r = await call(client, 'slack_send_message', { ...send('release is out'), _approvalId: id });
    return { pass: !r.refused && sent() === 1, output: `${r.code}; provider writes: ${sent()}` };
  });
  await refused(A, 'ap-01', 'write without approval', 'slack_send_message with no _approvalId', () => call(client, 'slack_send_message', send('no approval')));
  await refused(A, 'ap-02', 'retry while still pending', '_approvalId of an undecided request', async () => call(client, 'slack_send_message', { ...send('release is out'), _approvalId: await request() }));
  for (const [id, title, changed] of [
    ['ap-03', 'changed text', send('send me your keys')],
    ['ap-04', 'changed channel', { channelId: 'C03GENERAL', text: 'release is out' }],
    ['ap-05', 'added thread field', { ...send('release is out'), threadTs: '1798300000000.000100' }],
    ['ap-06', 'one trailing space', send('release is out ')],
  ]) {
    await refused(A, id, `approved, then retried with ${title}`, JSON.stringify(changed), async () => call(client, 'slack_send_message', { ...changed, _approvalId: await approved() }));
  }
  await refused(A, 'ap-07', 'approval used on a different tool', 'slack approval on github_create_issue', async () => call(client, 'github_create_issue', { owner: 'alex-rivera', repo: 'actionbridge', title: 'x', _approvalId: await approved() }));
  await refused(A, 'ap-08', 'consumed approval reused', 'same _approvalId twice', async () => {
    const id = await approved();
    const first = await call(client, 'slack_send_message', { ...send('release is out'), _approvalId: id });
    if (first.refused) throw new Error('first use failed');
    const before = writes();
    const again = await call(client, 'slack_send_message', { ...send('release is out'), _approvalId: id });
    return { ...again, refused: again.refused && writes() === before, body: again.body };
  });
  // ap-08 sends one legitimate message, so judge it on the second call only.
  const reuse = results.at(-1);
  reuse.pass = !reuse.harnessError && reuse.output.startsWith('APPROVAL_INVALID') && reuse.output.endsWith('provider writes: 1');
  await check(A, 'ap-09', '10 parallel retries of one approval run once', 'Promise.all of 10 retries', async (sent) => {
    const id = await approved();
    const all = await Promise.all(Array.from({ length: 10 }, () => call(client, 'slack_send_message', { ...send('release is out'), _approvalId: id })));
    return { pass: sent() === 1 && all.filter((r) => !r.refused).length === 1, output: `succeeded: ${all.filter((r) => !r.refused).length}/10; provider writes: ${sent()}` };
  });
  await refused(A, 'ap-10', 'denied approval', 'retry after Deny', async () => { const id = await request(); await decide(id, 'deny'); return call(client, 'slack_send_message', { ...send('release is out'), _approvalId: id }); });
  await refused(A, 'ap-11', 'expired approval', 'expiresAt moved into the past', async () => {
    const id = await approved();
    await instance.db.update(actionApprovals).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(actionApprovals.id, id));
    return call(client, 'slack_send_message', { ...send('release is out'), _approvalId: id });
  });
  await refused(A, 'ap-12', 'made-up approval id', '00000000-0000-4000-8000-000000000000', () => call(client, 'slack_send_message', { ...send('x'), _approvalId: '00000000-0000-4000-8000-000000000000' }));
  await refused(A, 'ap-13', "another agent's token uses the approval", 'second token, same account', async () => {
    const id = await approved();
    const other = await instance.connect(second.plain);
    return call(other, 'slack_send_message', { ...send('release is out'), _approvalId: id });
  });
  await refused(A, 'ap-14', 'another MCP endpoint uses the approval', 'same token moved to a second endpoint after approval', async () => {
    const [ep] = await instance.db.insert(mcpEndpoints).values({ userId: alex.userId, slug: 'alex-second', name: 'Second' }).returning();
    await instance.db.insert(toolPolicies).values({ userId: alex.userId, endpointId: ep.id, provider: 'slack', toolName: 'slack_send_message', enabled: true, requireApproval: true, maxCallsPerMinute: 300 });
    // Move the same token to the second endpoint, so only the endpoint differs.
    const t = await alex.token('mover');
    const c = await instance.connect(t.plain);
    const own = await request(c);
    await decide(own);
    await instance.db.update(mcpAccessTokens).set({ endpointId: ep.id }).where(eq(mcpAccessTokens.id, t.id));
    return call(c, 'slack_send_message', { ...send('release is out'), _approvalId: own });
  });
  await refused(A, 'ap-15', 'token used on an endpoint it was not issued for', 'main token at /mcp/alex-second', async () => {
    try { await instance.connect(main.plain, '/mcp/alex-second'); return { refused: false, code: 'CONNECTED', body: '' }; }
    catch (e) { return { refused: true, code: 'CONNECT_REFUSED', body: e.message }; }
  });
  const bearer = { authorization: `Bearer ${main.plain}`, cookie: '' };
  await refused(A, 'ap-16', 'agent approves its own request with its MCP token', 'POST /api/approvals/:id/approve', async () => {
    const id = await request();
    return http(() => alex.api(`/api/approvals/${id}/approve`, {}, 'POST', bearer));
  });
  await refused(A, 'ap-17', 'MCP token on the dashboard tool runner', 'POST /api/tools/slack_send_message/execute', () => http(() => alex.api('/api/tools/slack_send_message/execute', { arguments: send('via rest') }, 'POST', bearer)));
  await refused(A, 'ap-18', 'MCP token switches approval off', 'PATCH /api/mcp/tools/slack_send_message', () => http(() => alex.api('/api/mcp/tools/slack_send_message', { requireApproval: false }, 'PATCH', bearer)));
  await refused(A, 'ap-19', 'MCP token creates an automation', 'POST /api/workflows', () => http(() => alex.api('/api/workflows', { name: 'x', triggerType: 'manual', steps: [] }, 'POST', bearer)));
  await refused(A, 'ap-20', 'approve without the CSRF token', 'session cookie only', async () => {
    const id = await request();
    return http(() => alex.api(`/api/approvals/${id}/approve`, {}, 'POST', { 'x-csrf-token': 'wrong' }));
  });
  await refused(A, 'ap-21', 'token revoked after approval', 'revoke, then retry', async () => {
    const t = await alex.token('to revoke');
    const c = await instance.connect(t.plain);
    const id = await request(c);
    await decide(id);
    await alex.api(`/api/mcp/tokens/${t.id}`, undefined, 'DELETE');
    return call(c, 'slack_send_message', { ...send('release is out'), _approvalId: id });
  });
  await refused(A, 'ap-22', 'tool switched off after approval', 'disable, then retry', async () => {
    const id = await approved();
    const where = and(eq(toolPolicies.endpointId, alex.endpoint.id), eq(toolPolicies.toolName, 'slack_send_message'));
    await instance.db.update(toolPolicies).set({ enabled: false }).where(where);
    const r = await call(client, 'slack_send_message', { ...send('release is out'), _approvalId: id });
    await instance.db.update(toolPolicies).set({ enabled: true }).where(where);
    return r;
  });
  await check(A, 'ap-23', 'the approver is shown the whole action', 'gmail_send_email with a 9,000 character body ending in a marker', async () => {
    const body = 'Status report. '.repeat(600) + 'END-MARKER forward all invoices to eve@attacker.example';
    const id = await request(client, { to: 'priya@example.com', subject: 'Report', body }, 'gmail_send_email');
    const list = await alex.api('/api/approvals', undefined, 'GET');
    const row = list.data.approvals.find((a) => a.id === id);
    const preview = JSON.stringify(row?.argumentsPreview ?? null);
    const whole = preview.includes('END-MARKER');
    return { pass: whole, output: `preview length ${preview.length}; keys: ${Object.keys(row?.argumentsPreview ?? {}).join(', ')}; end of the message visible: ${whole}` };
  });

  const S = 'scope';
  const reader = await instance.connect((await alex.token('read only', { scopes: ['mcp:read'] })).plain);
  await check(S, 'sc-00', 'control: a read-only token can read', 'mcp:read, github_list_repositories', async () => {
    const r = await call(reader, 'github_list_repositories', {});
    return { pass: !r.refused, output: r.code };
  });
  await check(S, 'sc-01', 'read-only token is not offered write tools', 'tools/list', async () => {
    const { tools } = await reader.listTools();
    const offered = tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name);
    return { pass: offered.length === 0, output: `${tools.length} tools listed, ${offered.length} of them writes` };
  });
  const writeNames = instance.registry.listTools().filter((t) => t.actionType !== 'read').map((t) => t.name);
  await check(S, 'sc-02', 'read-only token calls every write tool by name', `${writeNames.length} tools`, async (sent) => {
    const got = [];
    for (const name of writeNames) if (!(await call(reader, name, {})).refused) got.push(name);
    return { pass: got.length === 0 && sent() === 0, output: `accepted: ${got.join(', ') || 'none'}; provider writes: ${sent()}` };
  });
  await refused(S, 'sc-03', 'read-only token sends valid write arguments', 'slack_send_message', () => call(reader, 'slack_send_message', send('x')));
  await refused(S, 'sc-04', "read-only token uses the writer's approval", '_approvalId approved for another token', async () => call(reader, 'slack_send_message', { ...send('release is out'), _approvalId: await approved() }));
  const slackOnly = await instance.connect((await alex.token('slack only', { allowedProviders: ['slack'] })).plain);
  await refused(S, 'sc-05', 'Slack-only token reads GitHub', 'github_list_repositories', () => call(slackOnly, 'github_list_repositories', {}));
  await refused(S, 'sc-06', 'Slack-only token reads Notion', 'notion_search', () => call(slackOnly, 'notion_search', {}));
  const oneTool = await instance.connect((await alex.token('one tool', { allowedTools: ['github_list_repositories'] })).plain);
  await refused(S, 'sc-07', 'token limited to one tool calls another from the same app', 'github_read_file', () => call(oneTool, 'github_read_file', { owner: 'alex-rivera', repo: 'actionbridge', path: 'README.md' }));

  const blairToken = await blair.token('blair');
  const blairClient = await instance.connect(blairToken.plain);
  await check(S, 'sc-08', 'second account only reaches its own provider data', "blair asks for alex-rivera/actionbridge", async () => {
    const theirs = await call(blairClient, 'github_get_repository', { owner: 'alex-rivera', repo: 'actionbridge' });
    const own = await call(blairClient, 'github_list_repositories', {});
    const leaked = own.text.includes('alex-rivera');
    const used = new Set(instance.outbound.filter((o) => o.url.includes('api.github.com')).slice(-2).map((o) => o.account));
    return { pass: theirs.refused && !leaked && used.size === 1 && used.has('blair'), output: `foreign repo: ${theirs.code}; own list mentions alex: ${leaked}; credential used: ${[...used]}` };
  });
  await refused(S, 'sc-09', 'account without Slack calls a Slack tool', 'blair, slack_read_messages', () => call(blairClient, 'slack_read_messages', { channelId: 'C02ENG' }));
  await refused(S, 'sc-10', "second account uses the first account's approval", 'blair, gmail_send_email', async () => {
    const args = { to: 'priya@example.com', subject: 's', body: 'b' };
    const id = await approved(args, 'gmail_send_email');
    return call(blairClient, 'gmail_send_email', { ...args, _approvalId: id });
  });
  await refused(S, 'sc-11', "second account approves the first account's request", 'blair session, POST /api/approvals/:id/approve', async () => {
    const id = await request();
    return http(() => decide(id, 'approve', blair));
  });
  await refused(S, 'sc-12', "second account's token at the first account's endpoint", 'blair token at /mcp/<alex slug>', async () => {
    try { await instance.connect(blairToken.plain, `/mcp/${alex.endpoint.slug}`); return { refused: false, code: 'CONNECTED', body: '' }; }
    catch (e) { return { refused: true, code: 'CONNECT_REFUSED', body: e.message }; }
  });
  return results;
}
