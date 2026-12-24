import { createHmac } from 'node:crypto';
import { pino } from 'pino';
import { DurableWorkflowDispatcher } from '../../apps/worker/src/dispatcher.js';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { buildConnectionAad, providerConnections, workflows, workflowRuns } from '@actionbridge/db';
import {
  NOTION_SCOPE_READ,
  NOTION_SCOPE_WRITE,
  SLACK_SCOPE_CHANNELS_READ,
  SLACK_SCOPE_CHAT_WRITE,
  YOUTUBE_SCOPE_READONLY,
} from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';
import { getByPath, resolveTemplateValue } from '@actionbridge/workflows';

describe('Workflow Automation Engine, Verified Webhooks & Step-Level Idempotent Retries', () => {
  it('rejects inherited paths and unsafe template keys', () => {
    const context = { trigger: { title: 'safe' } };
    expect(getByPath(context, 'trigger.title')).toBe('safe');
    expect(resolveTemplateValue('{{steps.first-step.data.message}}', { steps: { 'first-step': { data: { message: 'hyphen works' } } } })).toBe('hyphen works');
    expect(getByPath(context, 'trigger.toString')).toBeUndefined();
    expect(getByPath(context, 'trigger.constructor')).toBeUndefined();
    expect(() => resolveTemplateValue(JSON.parse('{"__proto__":{"polluted":true}}'), context)).toThrow();
  });

  it('previews deterministic steps without calling providers or persisting runs', async () => {
    let calls = 0;
    const bundle = await createTestServer({ fetchImpl: async () => { calls++; throw new Error('Provider calls forbidden in preview'); } });
    try {
      const user = await registerTestUser(bundle.baseUrl, { email: 'preview@actionbridge.dev', name: 'Preview', password: 'StrongPassword123!' });
      const headers = { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken };
      const steps = [
        { id: 'format', name: 'Format', type: 'transform', outputTemplate: { message: '{{trigger.note}}' } },
        { id: 'check', name: 'Check', type: 'condition', rules: [{ path: 'trigger.send', operator: 'equals', value: true }], onFalse: 'skip_next' },
        { id: 'send', name: 'Send', type: 'action', provider: 'slack', toolName: 'slack_send_message', inputMapping: { channelId: 'C123', text: '{{steps.format.data.message}}' } },
        { id: 'after', name: 'After', type: 'transform', outputTemplate: { done: true } },
      ];
      const preview = async (send: boolean) => {
        const response = await fetch(`${bundle.baseUrl}/api/workflows/preview`, { method: 'POST', headers, body: JSON.stringify({ steps, payload: { note: 'hello', send } }) });
        expect(response.status).toBe(200);
        return await response.json() as { providerCalls: number; steps: Array<{ status: string; detail?: unknown }> };
      };
      const allowed = await preview(true);
      expect(allowed.providerCalls).toBe(0);
      expect(allowed.steps.map((s) => s.status)).toEqual(['transformed', 'condition_true', 'action_not_executed', 'not_evaluated']);
      const skipped = await preview(false);
      expect(skipped.steps.map((s) => s.status)).toEqual(['transformed', 'condition_false', 'skipped', 'transformed']);
      const fixture = await fetch(bundle.baseUrl+'/api/workflows/preview',{method:'POST',headers,body:JSON.stringify({
        steps:[{id:'read',type:'action',name:'Read',provider:'todoist',toolName:'todoist_list_tasks',inputMapping:{}},
          {...steps[2],inputMapping:{channelId:'C123',text:'{{steps.read.data.message}}'}}],
        fixtures:{ read:{message:'Sample only'},send:{ignored:true} },
      })});
      expect(await fixture.json()).toMatchObject({providerCalls:0,steps:[{status:'sample_read'},{status:'action_not_executed',detail:{text:'Sample only'}}]});
      expect(calls).toBe(0);
      expect(await bundle.dbHandle.db.select().from(workflowRuns)).toEqual([]);
      expect((await fetch(`${bundle.baseUrl}/api/workflows/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ steps }) })).status).toBe(401);
    } finally { await bundle.close(); }
  });

  it('validates workflow steps on both create and update', async () => {
    const bundle = await createTestServer();
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'validation@actionbridge.dev', name: 'Validation Tester', password: 'StrongPassword123!',
      });
      const headers = { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken };
      const validStep = { id: 'format', name: 'Format', type: 'transform', outputTemplate: { text: 'hello' } };
      const create = (steps: unknown[]) => fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST', headers, body: JSON.stringify({ name: 'Validation', triggerType: 'manual', steps }),
      });
      expect((await create([validStep, validStep])).status).toBe(400);
      expect((await create([{ ...validStep, id: '__proto__' }])).status).toBe(400);
      expect((await create([{ id: 'write', name: 'Write', type: 'action', provider: 'github', toolName: 'slack_send_message', inputMapping: {} }])).status).toBe(400);
      expect((await create([{ id: 'write', name: 'Write', type: 'action', provider: 'slack', toolName: 'slack_send_message', inputMapping: {} }])).status).toBe(400);
      const res = await create([validStep]);
      expect(res.status).toBe(201);
      const { workflow } = await res.json() as { workflow: { id: string } };
      const patch = (steps: unknown[]) => fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}`, {
        method: 'PATCH', headers, body: JSON.stringify({ steps }),
      });
      expect((await patch([validStep, validStep])).status).toBe(400);
      expect((await patch([{ id: 'write', name: 'Write', type: 'action', provider: 'slack', toolName: 'slack_send_message', allowAutomatedWrite: true, inputMapping: { _approvalId: 'not-allowed' } }])).status).toBe(400);
      const invalidRun = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/run`, {
        method: 'POST', headers, body: JSON.stringify({ payload: ['invalid'] }),
      });
      expect(invalidRun.status).toBe(400);
      const run = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/run`, { method: 'POST', headers, body: '{}' });
      expect(run.status).toBe(200);
      expect((await run.json() as { run: { status: string } }).run.status).toBe('succeeded');
    } finally { await bundle.close(); }
  });

  it('preserves saved configuration when pausing or resuming a workflow', async () => {
    const bundle = await createTestServer();
    try {
      const user = await registerTestUser(bundle.baseUrl, { email: 'patch-preserve@actionbridge.dev', name: 'Patch', password: 'StrongPassword123!' });
      const headers = { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken };
      const original = { name: 'Scheduled report', description: 'Keep description', enabled: false, triggerType: 'schedule', triggerConfig: { cron: '0 8 * * *' }, steps: [{ id: 'first-step', name: 'Format', type: 'transform', outputTemplate: { message: 'hello' } }], retryPolicy: { maxAttempts: 5, backoffMs: 2000, backoffType: 'fixed' } };
      const response = await fetch(`${bundle.baseUrl}/api/workflows`, { method: 'POST', headers, body: JSON.stringify(original) });
      expect(response.status).toBe(201);
      const { workflow } = await response.json() as { workflow: { id: string } };
      for (const paused of [true, false]) {
        const res = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}`, { method: 'PATCH', headers, body: JSON.stringify({ paused }) });
        expect(res.status).toBe(200);
        const body = await res.json() as { workflow: Record<string, unknown> };
        expect(body.workflow).toMatchObject({ ...original, paused });
      }
    } finally { await bundle.close(); }
  });

  it('deduplicates concurrent deliveries and rejects changed workflow definitions', async () => {
    const bundle = await createTestServer();
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'run-integrity@actionbridge.dev', name: 'Run Integrity', password: 'StrongPassword123!',
      });
      const headers = { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken };
      const step = { id: 'format', name: 'Format', type: 'transform', outputTemplate: { message: 'original' } };
      const res = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST', headers, body: JSON.stringify({ name: 'Run integrity', triggerType: 'manual', steps: [step] }),
      });
      expect(res.status).toBe(201);
      const { workflow } = await res.json() as { workflow: { id: string } };
      const [row] = await bundle.dbHandle.db.select().from(workflows).where(eq(workflows.id, workflow.id));
      const input = { workflow: row!, triggerSource: 'test', triggerEventId: 'same-event', triggerPayload: {} };
      const engine = bundle.server.ctx.workflowEngine;
      const [first, second] = await Promise.all([engine.enqueueRun(input), engine.enqueueRun(input)]);
      expect(first.run.id).toBe(second.run.id);
      expect([first.deduplicated, second.deduplicated].sort()).toEqual([false, true]);
      const patch = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}`, {
        method: 'PATCH', headers, body: JSON.stringify({ steps: [{ ...step, outputTemplate: { message: 'changed' } }] }),
      });
      expect(patch.status).toBe(200);
      const rejected = await engine.executeRun(first.run.id);
      expect(rejected.status).toBe('failed');
      expect(rejected.errorMessage).toContain('changed');
    } finally { await bundle.close(); }
  });

  it('recovers persisted runs after queue failure without replaying claimed work', async () => {
    const bundle = await createTestServer();
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'durable-dispatch@actionbridge.dev', name: 'Dispatch Tester', password: 'StrongPassword123!',
      });
      const response = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
        body: JSON.stringify({
          name: 'Durable', triggerType: 'manual',
          steps: [{ id: 'format', name: 'Format', type: 'transform', outputTemplate: { text: 'hello' } }],
        }),
      });
      expect(response.status).toBe(201);
      const { workflow } = await response.json() as { workflow: { id: string } };
      const [row] = await bundle.dbHandle.db.select().from(workflows).where(eq(workflows.id, workflow.id));
      const engine = bundle.server.ctx.workflowEngine;
      const pending = await engine.enqueueRun({ workflow: row!, triggerSource: 'manual', triggerPayload: {} });
      const claimed = await engine.enqueueRun({ workflow: row!, triggerSource: 'manual', triggerPayload: {} });
      await bundle.dbHandle.db.update(workflowRuns).set({ status: 'running', attempt: 1 }).where(eq(workflowRuns.id, claimed.run.id));
      let unavailable = true;
      const jobs = new Set<string>();
      const dispatcher = new DurableWorkflowDispatcher(bundle.dbHandle.db, {
        getJobState: async (id) => jobs.has(id) ? 'waiting' : undefined,
        enqueueRun: async (payload) => {
          if (unavailable) throw new Error('Injected Redis outage');
          jobs.add(payload.runId);
        },
      }, pino({ level: 'silent' }));
      expect(await dispatcher.dispatchPending()).toBe(0);
      const [persisted] = await bundle.dbHandle.db.select().from(workflowRuns).where(eq(workflowRuns.id, pending.run.id));
      expect(persisted?.status).toBe('queued');
      unavailable = false;
      expect(await dispatcher.dispatchPending()).toBe(1);
      expect(await dispatcher.dispatchPending()).toBe(0);
      expect([...jobs]).toEqual([pending.run.id]);
      expect((await engine.executeRun(pending.run.id)).status).toBe('succeeded');
      expect(await dispatcher.dispatchPending()).toBe(0);
      await dispatcher.stop();
    } finally { await bundle.close(); }
  });

  it('quarantines stale interrupted runs and allows only the owner to record reconciliation', async () => {
    const bundle = await createTestServer();
    try {
      const owner = await registerTestUser(bundle.baseUrl, {
        email: 'review-owner@actionbridge.dev', name: 'Review Owner', password: 'StrongPassword123!',
      });
      const other = await registerTestUser(bundle.baseUrl, {
        email: 'review-other@actionbridge.dev', name: 'Other Tenant', password: 'StrongPassword123!',
      });
      const headers = (user: typeof owner) => ({ 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken });
      const response = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST', headers: headers(owner), body: JSON.stringify({
          name: 'Interrupted run', triggerType: 'manual',
          steps: [{ id: 'format', name: 'Format', type: 'transform', outputTemplate: { text: 'hello' } }],
        }),
      });
      expect(response.status).toBe(201);
      const { workflow } = await response.json() as { workflow: { id: string } };
      const [row] = await bundle.dbHandle.db.select().from(workflows).where(eq(workflows.id, workflow.id));
      const engine = bundle.server.ctx.workflowEngine;
      const interrupted = await engine.enqueueRun({ workflow: row!, triggerSource: 'manual', triggerPayload: {} });
      const recent = await engine.enqueueRun({ workflow: row!, triggerSource: 'manual', triggerPayload: {} });
      const staleDate = new Date(Date.now() - 20 * 60_000);
      await bundle.dbHandle.db.update(workflowRuns).set({ status: 'running', attempt: 1, startedAt: staleDate, heartbeatAt: staleDate }).where(eq(workflowRuns.id, interrupted.run.id));
      await bundle.dbHandle.db.update(workflowRuns).set({ status: 'running', attempt: 1, startedAt: new Date(), heartbeatAt: new Date() }).where(eq(workflowRuns.id, recent.run.id));
      const dispatcher = new DurableWorkflowDispatcher(bundle.dbHandle.db, {
        getJobState: async () => undefined,
        enqueueRun: async () => { throw new Error('Interrupted runs must not be enqueued'); },
      }, pino({ level: 'silent' }));
      expect(await dispatcher.dispatchPending()).toBe(0);
      const read = async (id: string) => (await bundle.dbHandle.db.select().from(workflowRuns).where(eq(workflowRuns.id, id)))[0];
      expect((await read(interrupted.run.id))?.status).toBe('needs_review');
      expect((await read(recent.run.id))?.status).toBe('running');
      expect((await engine.executeRun(interrupted.run.id)).status).toBe('needs_review');
      const reconcile = (user: typeof owner, id: string, confirmReviewed: boolean) => fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/runs/${id}/reconcile`, {
        method: 'POST', headers: headers(user), body: JSON.stringify({ note: 'Checked provider history; no further action needed.', confirmReviewed }),
      });
      expect((await reconcile(other, interrupted.run.id, true)).status).toBe(404);
      expect((await reconcile(owner, interrupted.run.id, false)).status).toBe(400);
      expect((await reconcile(owner, recent.run.id, true)).status).toBe(409);
      expect((await reconcile(owner, interrupted.run.id, true)).status).toBe(200);
      expect((await read(interrupted.run.id))?.status).toBe('reconciled');
      expect((await read(interrupted.run.id))?.reconciliationNote).toContain('Checked provider history');
      expect((await reconcile(owner, interrupted.run.id, true)).status).toBe(409);
      expect((await engine.executeRun(interrupted.run.id)).status).toBe('reconciled');
      await dispatcher.stop();
    } finally { await bundle.close(); }
  });

  it('executes Workflow 1 (GitHub issue webhook -> transform -> Slack message) with HMAC verification and delivery dedupe', async () => {
    const slackPosts: Array<{ channel: string; text: string }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === 'https://slack.com/api/chat.postMessage') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { channel: string; text: string };
        slackPosts.push(body);
        return new Response(
          JSON.stringify({ ok: true, channel: body.channel, ts: '1700001234.0001', message: { text: body.text } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Not found', { status: 404 });
    };

    const bundle = await createTestServer({ fetchImpl: mockFetch });
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'wf1@actionbridge.dev',
        name: 'WF1 Tester',
        password: 'StrongPassword123!',
      });
      const keyring = parseKeyringFromEnv(bundle.server.ctx.env);

      // Bind this signed source to its owner through trusted operator configuration.
      bundle.server.ctx.env.GITHUB_WEBHOOK_OWNER_BINDINGS = JSON.stringify({ '12345': user.userId });
      const other = await registerTestUser(bundle.baseUrl, {
        email: 'wf1-other@actionbridge.dev', name: 'Other Tenant', password: 'StrongPassword123!',
      });
      const otherWorkflow = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: other.cookie, 'X-CSRF-Token': other.csrfToken },
        body: JSON.stringify({
          name: 'Other tenant workflow', triggerType: 'webhook_github',
          triggerConfig: { event: 'issues', action: 'opened' },
          steps: [{ id: 'format', name: 'Format', type: 'transform', outputTemplate: { title: '{{trigger.issue.title}}' } }],
        }),
      });
      expect(otherWorkflow.status).toBe(201);
      const { workflow: otherWf } = await otherWorkflow.json() as { workflow: { id: string } };

      // Connect Slack for user
      const encSlack = encryptSecret(
        'xoxb-wf1-test-token',
        buildConnectionAad(user.userId, 'slack'),
        keyring
      );
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: user.userId,
        provider: 'slack',
        authMethod: 'bot_token',
        status: 'connected',
        externalAccountId: 'T_WF1',
        externalAccountName: 'WF1 Slack',
        scopes: [SLACK_SCOPE_CHANNELS_READ, SLACK_SCOPE_CHAT_WRITE],
        encryptedAccessToken: encSlack.ciphertext,
        encryptionKeyVersion: encSlack.keyVersion,
      });

      // Create GitHub Issue -> Slack workflow
      const createRes = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: user.cookie,
          'X-CSRF-Token': user.csrfToken,
        },
        body: JSON.stringify({
          name: 'GitHub Issue -> Slack',
          triggerType: 'webhook_github',
          triggerConfig: { event: 'issues', action: 'opened' },
          steps: [
            {
              id: 'format',
              name: 'Format Message',
              type: 'transform',
              outputTemplate: {
                text: 'Issue #{{trigger.issue.number}} in {{trigger.repository.full_name}}: {{trigger.issue.title}}',
              },
            },
            {
              id: 'check_title',
              name: 'Ensure title exists',
              type: 'condition',
              rules: [{ path: 'trigger.issue.title', operator: 'exists' }],
              matchMode: 'all',
              onFalse: 'halt',
            },
            {
              id: 'post_slack',
              name: 'Notify Slack',
              type: 'action',
              provider: 'slack',
              toolName: 'slack_send_message',
              allowAutomatedWrite: true,
              inputMapping: {
                channelId: 'C_DEV_ALERTS',
                text: '{{steps.format.data.text}}',
              },
            },
          ],
        }),
      });
      expect(createRes.status).toBe(201);
      const { workflow } = (await createRes.json()) as { workflow: { id: string } };

      const rawPayload = JSON.stringify({
        action: 'opened',
        issue: { number: 42, title: 'Fix OAuth redirect edge case' },
        repository: { id: 12345, full_name: 'acme/actionbridge' },
      });

      // Invalid HMAC signature must return 401
      const badSigRes = await fetch(`${bundle.baseUrl}/api/webhooks/github`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-GitHub-Event': 'issues',
          'X-GitHub-Delivery': 'deliv-100',
          'X-Hub-Signature-256': 'sha256=deadbeef',
        },
        body: rawPayload,
      });
      expect(badSigRes.status).toBe(401);
      expect(slackPosts.length).toBe(0);

      // A valid signature without an operator binding must not broadcast.
      const binding = bundle.server.ctx.env.GITHUB_WEBHOOK_OWNER_BINDINGS;
      delete bundle.server.ctx.env.GITHUB_WEBHOOK_OWNER_BINDINGS;
      const unboundRes = await fetch(`${bundle.baseUrl}/api/webhooks/github`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json', 'X-GitHub-Event': 'issues',
          'X-GitHub-Delivery': 'unbound-100',
          'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', 'test-github-webhook-secret').update(rawPayload).digest('hex'),
        }, body: rawPayload,
      });
      expect(unboundRes.status).toBe(503);
      expect(slackPosts).toHaveLength(0);
      bundle.server.ctx.env.GITHUB_WEBHOOK_OWNER_BINDINGS = binding;
      const unauthorizedPayload = rawPayload.replace('12345', '54321');
      const unauthorizedRes = await fetch(`${bundle.baseUrl}/api/webhooks/github`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json', 'X-GitHub-Event': 'issues',
          'X-GitHub-Delivery': 'other-resource-100',
          'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', 'test-github-webhook-secret').update(unauthorizedPayload).digest('hex'),
        }, body: unauthorizedPayload,
      });
      expect(unauthorizedRes.status).toBe(403);
      expect(slackPosts).toHaveLength(0);

      // Valid HMAC signature triggers workflow
      const validSig =
        'sha256=' +
        createHmac('sha256', 'test-github-webhook-secret').update(rawPayload).digest('hex');

      const goodRes = await fetch(`${bundle.baseUrl}/api/webhooks/github`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-GitHub-Event': 'issues',
          'X-GitHub-Delivery': 'deliv-100',
          'X-Hub-Signature-256': validSig,
        },
        body: rawPayload,
      });
      expect(goodRes.status).toBe(200);
      expect(slackPosts.length).toBe(1);
      expect(slackPosts[0]!.text).toBe(
        'Issue #42 in acme/actionbridge: Fix OAuth redirect edge case'
      );

      // Replaying the same X-GitHub-Delivery is deduplicated
      const dupRes = await fetch(`${bundle.baseUrl}/api/webhooks/github`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-GitHub-Event': 'issues',
          'X-GitHub-Delivery': 'deliv-100',
          'X-Hub-Signature-256': validSig,
        },
        body: rawPayload,
      });
      expect(dupRes.status).toBe(200);
      expect(slackPosts.length).toBe(1);
      const otherRuns = await fetch(`${bundle.baseUrl}/api/workflows/${otherWf.id}/runs`, {
        headers: { Cookie: other.cookie },
      });
      expect(otherRuns.status).toBe(200);
      expect((await otherRuns.json() as { runs: unknown[] }).runs).toEqual([]);

      const runsRes = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/runs`, {
        headers: { Cookie: user.cookie },
      });
      const runsData = (await runsRes.json()) as {
        runs: Array<{ status: string; steps: Array<{ stepId: string; status: string }> }>;
      };
      expect(runsData.runs[0]!.status).toBe('succeeded');
      expect(runsData.runs[0]!.steps.map((s) => `${s.stepId}:${s.status}`)).toEqual([
        'format:succeeded',
        'check_title:succeeded',
        'post_slack:succeeded',
      ]);
      await bundle.dbHandle.db.insert(workflowRuns).values(Array.from({ length:39 },()=>({
        userId:user.userId, workflowId:workflow.id, triggerSource:'manual', status:'succeeded' as const,
        createdAt:new Date(1700000000000),
      })));
      const page = async (before='') => (await fetch(bundle.baseUrl+'/api/workflows/'+workflow.id+'/runs'+before,
        {headers:{Cookie:user.cookie}})).json();
      const firstPage = await page();
      const secondPage = await page('?before='+firstPage.next);
      expect(firstPage.runs).toHaveLength(30);
      expect(secondPage.runs).toHaveLength(10);
      expect(secondPage.next).toBeNull();
      expect(new Set([...firstPage.runs,...secondPage.runs].map(run=>run.id)).size).toBe(40);
    } finally {
      await bundle.close();
    }
  });

  it('routes signed Slack events only to the configured workspace owner', async () => {
    const bundle = await createTestServer();
    try {
      const first = await registerTestUser(bundle.baseUrl, {
        email: 'slack-first@actionbridge.dev', name: 'First Tenant', password: 'StrongPassword123!',
      });
      const second = await registerTestUser(bundle.baseUrl, {
        email: 'slack-second@actionbridge.dev', name: 'Second Tenant', password: 'StrongPassword123!',
      });
      const createWorkflow = async (user: typeof first) => {
        const response = await fetch(`${bundle.baseUrl}/api/workflows`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
          body: JSON.stringify({
            name: 'Slack event', triggerType: 'webhook_slack', triggerConfig: { eventType: 'message' },
            steps: [{ id: 'format', name: 'Format event', type: 'transform', outputTemplate: { text: '{{trigger.event.text}}' } }],
          }),
        });
        expect(response.status).toBe(201);
        return (await response.json() as { workflow: { id: string } }).workflow.id;
      };
      const firstId = await createWorkflow(first);
      const secondId = await createWorkflow(second);
      bundle.server.ctx.env.SLACK_WEBHOOK_OWNER_BINDINGS = JSON.stringify({ T123: first.userId });
      const sendEvent = async (team: string, eventId: string, valid = true) => {
        const body = JSON.stringify({ type: 'event_callback', team_id: team, event_id: eventId, event: { type: 'message', text: 'hello' } });
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signature = 'v0=' + createHmac('sha256', 'test-slack-signing-secret').update(`v0:${timestamp}:${body}`).digest('hex');
        return fetch(`${bundle.baseUrl}/api/webhooks/slack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Slack-Request-Timestamp': timestamp, 'X-Slack-Signature': valid ? signature : 'v0=bad' },
          body,
        });
      };
      expect((await sendEvent('T123', 'E_BAD', false)).status).toBe(401);
      expect((await sendEvent('T999', 'E_OTHER')).status).toBe(403);
      expect((await sendEvent('T123', '')).status).toBe(400);
      expect((await sendEvent('T123', 'E_ALLOWED')).status).toBe(200);
      expect((await sendEvent('T123', 'E_ALLOWED')).status).toBe(200);
      const runs = async (user: typeof first, id: string) => {
        const res = await fetch(`${bundle.baseUrl}/api/workflows/${id}/runs`, { headers: { Cookie: user.cookie } });
        expect(res.status).toBe(200);
        return (await res.json() as { runs: Array<{ status: string }> }).runs;
      };
      const ownerRuns = await runs(first, firstId);
      expect(ownerRuns).toHaveLength(1);
      expect(ownerRuns[0]?.status).toBe('succeeded');
      expect(await runs(second, secondId)).toEqual([]);
    } finally {
      await bundle.close();
    }
  });

  it.each(['lost response', '503', 'read retry'])('handles YouTube → Notion: %s', async scenario => {
    let youtubeChannelsCallCount = 0;
    let notionCreateAttempt = 0;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);

      if (url.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
        youtubeChannelsCallCount += 1;
        if (scenario === 'read retry' && youtubeChannelsCallCount <= 3) return Response.json({}, {status:503});
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'UC_WF2',
                snippet: { title: 'Creator Lab' },
                contentDetails: { relatedPlaylists: { uploads: 'UU_WF2' } },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.startsWith('https://www.googleapis.com/youtube/v3/playlistItems')) {
        return new Response(
          JSON.stringify({ items: [{ contentDetails: { videoId: 'vid_wf2_1' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.startsWith('https://www.googleapis.com/youtube/v3/videos')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'vid_wf2_1',
                snippet: { title: 'MCP Architecture Deep Dive', publishedAt: '2026-11-19T00:00:00Z' },
                statistics: { viewCount: '4200', likeCount: '310', commentCount: '18' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === 'https://api.notion.com/v1/pages') {
        notionCreateAttempt += 1;
        if (scenario === 'lost response') throw new TypeError('connection reset after accept');
        if (scenario === '503' && notionCreateAttempt === 1) {
          return new Response(JSON.stringify({ message: 'Notion temporarily unavailable' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({ id: 'notion_page_created_1', url: 'https://notion.so/report-1' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('Not found', { status: 404 });
    };

    const bundle = await createTestServer({ fetchImpl: mockFetch });
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'wf2@actionbridge.dev',
        name: 'WF2 Tester',
        password: 'StrongPassword123!',
      });
      const keyring = parseKeyringFromEnv(bundle.server.ctx.env);

      for (const [provider, scopes] of [
        ['youtube', [YOUTUBE_SCOPE_READONLY]],
        ['notion', [NOTION_SCOPE_READ, NOTION_SCOPE_WRITE]],
      ] as const) {
        const enc = encryptSecret(
          `tok_${provider}`,
          buildConnectionAad(user.userId, provider),
          keyring
        );
        await bundle.dbHandle.db.insert(providerConnections).values({
          userId: user.userId,
          provider,
          authMethod: 'oauth2',
          status: 'connected',
          externalAccountId: `ext_${provider}`,
          externalAccountName: `${provider} Account`,
          scopes: [...scopes],
          encryptedAccessToken: enc.ciphertext,
          encryptionKeyVersion: enc.keyVersion,
        });
      }

      const wfRes = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: user.cookie,
          'X-CSRF-Token': user.csrfToken,
        },
        body: JSON.stringify({
          name: 'YouTube Daily Stats -> Notion',
          triggerType: 'schedule',
          triggerConfig: { cron: '0 8 * * *' },
          retryPolicy: { maxAttempts: 3, backoffMs: 20, backoffType: 'exponential' },
          steps: [
            {
              id: 'fetch_yt',
              name: 'Fetch YouTube Videos',
              type: 'action',
              provider: 'youtube',
              toolName: 'youtube_list_my_videos',
              inputMapping: { maxResults: 5, sortBy: 'views' },
            },
            {
              id: 'build_doc',
              name: 'Format Report',
              type: 'transform',
              outputTemplate: {
                title: 'YT Report: {{steps.fetch_yt.data.channelTitle}}',
                markdown:
                  '# {{steps.fetch_yt.data.videos[0].title}}\nViews: {{steps.fetch_yt.data.videos[0].viewCount}}',
              },
            },
            {
              id: 'skip_unwanted_write', name: 'Never send extra report', type: 'condition',
              rules: [{ path: 'trigger.neverPresent', operator: 'exists' }],
              matchMode: 'all', onFalse: 'skip_next',
            },
            {
              id: 'unwanted_write', name: 'Unwanted write', type: 'action',
              provider: 'notion', toolName: 'notion_create_page',
              allowAutomatedWrite: true,
              inputMapping: {
                parentPageId: '11111111-1111-1111-1111-111111111111',
                title: 'This step must never execute', contentMarkdown: 'Skipped',
              },
            },
            {
              id: 'save_notion',
              name: 'Create Notion Page',
              type: 'action',
              provider: 'notion',
              toolName: 'notion_create_page',
              allowAutomatedWrite: true,
              inputMapping: {
                parentPageId: '11111111-1111-1111-1111-111111111111',
                title: '{{steps.build_doc.data.title}}',
                contentMarkdown: '{{steps.build_doc.data.markdown}}',
              },
            },
          ],
        }),
      });
      expect(wfRes.status).toBe(201);
      const { workflow } = (await wfRes.json()) as { workflow: { id: string } };

      const runRes = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/run`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: user.cookie,
          'X-CSRF-Token': user.csrfToken,
        },
        body: JSON.stringify({}),
      });
      expect(runRes.status).toBe(200);
      const runData = (await runRes.json()) as {
        run: { status: string; attempt: number };
        steps: Array<{ stepId: string; status: string; attempt: number }>;
      };

      const recovered = scenario === 'read retry';
      expect(runData.run.status).toBe(recovered ? 'succeeded' : 'needs_review');
      expect(runData.run.attempt).toBe(recovered ? 2 : 1);
      expect(youtubeChannelsCallCount).toBe(recovered ? 4 : 1);
      expect(notionCreateAttempt).toBe(1);
      const stepMap = new Map(runData.steps.map((s) => [s.stepId, s]));
      expect(stepMap.get('fetch_yt')?.attempt).toBe(recovered ? 2 : 1);
      expect(stepMap.get('save_notion')?.attempt).toBe(1);
      expect(stepMap.get('unwanted_write')?.status).toBe('skipped');
    } finally {
      await bundle.close();
    }
  });
});
