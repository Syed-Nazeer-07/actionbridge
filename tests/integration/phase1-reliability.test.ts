import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import {
  buildConnectionAad,
  providerConnections,
  sessions,
  toolPolicies,
  workflowRuns,
  workflows,
} from '@actionbridge/db';
import { SLACK_SCOPE_CHANNELS_READ, SLACK_SCOPE_CHAT_WRITE } from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { planScheduledOccurrences } from '@actionbridge/workflows';
import { DurableWorkflowDispatcher } from '../../apps/worker/src/dispatcher.js';
import { createTestServer, registerTestUser } from './helpers.js';

const PASSWORD = 'StrongPassword123!';
const BOT_TOKEN = '123456789:test-bot-token-AAAAAAAAAAAAAAAAAAAA';

describe('Phase 1 Backend Reliability & Performance', () => {
  it('monitors API, database, queue and worker health independently without leaking internals', async () => {
    const bundle = await createTestServer();
    try {
      const baseline = await bundle.server.app.inject({ method: 'GET', url: '/health' });
      expect(baseline.statusCode).toBe(200);
      expect(baseline.headers['cache-control']).toBe('no-store');
      expect(baseline.json()).toMatchObject({
        status: 'ok',
        api: { ok: true },
        database: { ok: true },
        queue: { driver: 'memory', ok: true },
        worker: { status: 'local', ok: true },
        services: {
          api: { ok: true },
          database: { ok: true },
          queue: { driver: 'memory', ok: true },
          worker: { status: 'local', ok: true },
        },
      });

      // Worker offline while API, DB and Queue remain healthy.
      bundle.server.ctx.checkWorkerHealth = async () => ({
        status: 'offline',
        ok: false,
        lastHeartbeatAt: null,
        lastDispatchAt: null,
        lastScheduleAt: null,
        heartbeatAgeMs: null,
        restarts: 2,
      });

      const degradedHealth = await bundle.server.app.inject({ method: 'GET', url: '/health' });
      expect(degradedHealth.statusCode).toBe(503);
      expect(degradedHealth.json()).toMatchObject({
        status: 'degraded',
        api: { ok: true },
        database: { ok: true },
        queue: { ok: true },
        worker: { status: 'offline', ok: false, restarts: 2 },
      });

      // /ready checks database reachability independently of worker liveness.
      const dbReady = await bundle.server.app.inject({ method: 'GET', url: '/ready' });
      expect(dbReady.statusCode).toBe(200);
      expect(dbReady.json()).toMatchObject({ ready: true, database: { ok: true } });

      const autoReadyOffline = await bundle.server.app.inject({ method: 'GET', url: '/ready/automation' });
      expect(autoReadyOffline.statusCode).toBe(503);
      expect(autoReadyOffline.json()).toMatchObject({ ready: false, automation: 'offline' });

      // Worker delayed state.
      bundle.server.ctx.checkWorkerHealth = async () => ({
        status: 'delayed',
        ok: false,
        lastHeartbeatAt: new Date().toISOString(),
        lastDispatchAt: new Date(Date.now() - 40_000).toISOString(),
        lastScheduleAt: new Date().toISOString(),
        heartbeatAgeMs: 500,
        restarts: 0,
      });
      const delayedHealth = await bundle.server.app.inject({ method: 'GET', url: '/health' });
      expect(delayedHealth.statusCode).toBe(503);
      expect(delayedHealth.json()).toMatchObject({
        status: 'degraded',
        worker: { status: 'delayed', ok: false },
      });

      // Probe exception never leaks sensitive text.
      bundle.server.ctx.checkWorkerHealth = async () => {
        throw new Error('private-worker-redis-secret');
      };
      const thrownHealth = await bundle.server.app.inject({ method: 'GET', url: '/health' });
      expect(thrownHealth.statusCode).toBe(503);
      expect(thrownHealth.body).not.toContain('private-');

      // Worker healthy restores 200 across /health and /ready/automation.
      bundle.server.ctx.checkWorkerHealth = async () => ({
        status: 'healthy',
        ok: true,
        lastHeartbeatAt: new Date().toISOString(),
        lastDispatchAt: new Date().toISOString(),
        lastScheduleAt: new Date().toISOString(),
        heartbeatAgeMs: 250,
        restarts: 1,
      });
      const healthyRes = await bundle.server.app.inject({ method: 'GET', url: '/health' });
      expect(healthyRes.statusCode).toBe(200);
      expect(healthyRes.json()).toMatchObject({
        status: 'ok',
        worker: { status: 'healthy', ok: true, restarts: 1 },
      });
      const autoReadyOk = await bundle.server.app.inject({ method: 'GET', url: '/ready/automation' });
      expect(autoReadyOk.statusCode).toBe(200);
      expect(autoReadyOk.json()).toMatchObject({ ready: true, automation: 'healthy' });
    } finally {
      await bundle.close();
    }
  });

  it('detects interrupted runs quickly, reports missed/delayed schedules, and alerts the owner', async () => {
    const sent: Array<{ chat_id?: string; text: string }> = [];
    const bundle = await createTestServer({
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/getMe')) {
          return Response.json({ ok: true, result: { id: 1, is_bot: true, first_name: 'AlertBot', username: 'alert_bot' } });
        }
        if (url.endsWith('/sendMessage')) {
          sent.push(JSON.parse(String(init?.body ?? '{}')));
          return Response.json({ ok: true, result: { message_id: sent.length } });
        }
        return new Response('Not found', { status: 404 });
      },
    });
    try {
      const alice = await registerTestUser(bundle.baseUrl, {
        email: `alerts-${randomUUID()}@actionbridge.dev`,
        name: 'Alice',
        password: PASSWORD,
      });
      const bob = await registerTestUser(bundle.baseUrl, {
        email: `alerts-bob-${randomUUID()}@actionbridge.dev`,
        name: 'Bob',
        password: PASSWORD,
      });
      const headers = {
        'Content-Type': 'application/json',
        Cookie: alice.cookie,
        'X-CSRF-Token': alice.csrfToken,
      };

      expect(
        (await fetch(`${bundle.baseUrl}/api/integrations/telegram/connect-token`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ authMethod: 'bot_token', token: BOT_TOKEN }),
        })).status
      ).toBe(200);
      expect(
        (await fetch(`${bundle.baseUrl}/api/notifications`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ channel: 'telegram', target: '42' }),
        })).status
      ).toBe(200);
      expect(sent).toHaveLength(1);

      // 1. Verify missed schedule accounting across policies.
      const cursor = new Date('2030-06-03T12:00:00.000Z');
      const now = new Date('2030-06-03T12:30:25.000Z');
      const skipPlan = planScheduledOccurrences('0 * * * *', cursor, now, 'skip')!;
      expect(skipPlan.due).toHaveLength(0);
      expect(skipPlan.missedCount).toBe(1);
      expect(skipPlan.missedLatestAt?.toISOString()).toBe('2030-06-03T12:00:00.000Z');

      const latestPlan = planScheduledOccurrences('0 * * * *', cursor, now, 'run_latest')!;
      expect(latestPlan.due).toHaveLength(1);
      expect(latestPlan.missedCount).toBe(0);

      // 2. Create a scheduled workflow and trigger both missed and delayed schedule alerts.
      const wfRes = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Hourly Digest',
          triggerType: 'schedule',
          triggerConfig: { cron: '0 * * * *', missedPolicy: 'skip' },
          steps: [{ id: 'fmt', name: 'Format', type: 'transform', outputTemplate: { ok: true } }],
        }),
      });
      expect(wfRes.status).toBe(201);
      const { workflow } = (await wfRes.json()) as { workflow: { id: string } };

      await bundle.dbHandle.db.update(workflows).set({ nextRunAt: cursor }).where(eq(workflows.id, workflow.id));
      await bundle.server.ctx.workflowEngine.enqueueDueScheduledRuns(workflow.id, now);
      await vi.waitFor(() => expect(sent.some((m) => m.text.includes('missed a scheduled run'))).toBe(true));

      const delayedWfRes = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Delayed Digest',
          triggerType: 'schedule',
          triggerConfig: { cron: '0 * * * *', missedPolicy: 'run_latest' },
          steps: [{ id: 'fmt', name: 'Format', type: 'transform', outputTemplate: { ok: true } }],
        }),
      });
      const { workflow: delayedWf } = (await delayedWfRes.json()) as { workflow: { id: string } };
      await bundle.dbHandle.db.update(workflows).set({ nextRunAt: cursor }).where(eq(workflows.id, delayedWf.id));
      await bundle.server.ctx.workflowEngine.enqueueDueScheduledRuns(delayedWf.id, now);
      await vi.waitFor(() => expect(sent.some((m) => m.text.includes('was delayed'))).toBe(true));

      // 3. Stale running run is quarantined to needs_review and sends an interrupted alert.
      const staleTime = new Date(Date.now() - 10_000);
      const [staleRun] = await bundle.dbHandle.db
        .insert(workflowRuns)
        .values({
          workflowId: workflow.id,
          userId: alice.userId,
          triggerSource: 'manual',
          status: 'running',
          attempt: 1,
          startedAt: staleTime,
          heartbeatAt: staleTime,
        })
        .returning();

      const dispatcher = new DurableWorkflowDispatcher(
        bundle.dbHandle.db,
        {
          getJobState: async () => undefined,
          enqueueRun: async () => undefined,
        },
        pino({ level: 'silent' }),
        {
          staleRunTimeoutMs: 5_000,
          notices: bundle.server.ctx.toolEngine.notices,
        }
      );
      await dispatcher.dispatchPending();
      await dispatcher.stop();

      const [afterQuarantine] = await bundle.dbHandle.db
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.id, staleRun!.id));
      expect(afterQuarantine?.status).toBe('needs_review');
      await vi.waitFor(() => expect(sent.some((m) => m.text.includes('interrupted automation'))).toBe(true));

      // 4. Tenant-scoped alerts endpoint surfaces interrupted, overdue, and delayed runs.
      await bundle.dbHandle.db
        .update(workflows)
        .set({ nextRunAt: new Date(Date.now() - 10 * 60_000) })
        .where(eq(workflows.id, workflow.id));

      const aliceAlertsRes = await fetch(`${bundle.baseUrl}/api/workspace/alerts`, {
        headers: { Cookie: alice.cookie },
      });
      expect(aliceAlertsRes.status).toBe(200);
      const aliceAlerts = (await aliceAlertsRes.json()) as {
        interrupted: Array<{ runId: string }>;
        overdueSchedules: Array<{ workflowId: string }>;
        delayedRuns: Array<{ workflowId: string }>;
        totalAttentionCount: number;
      };
      expect(aliceAlerts.interrupted.some((r) => r.runId === staleRun!.id)).toBe(true);
      expect(aliceAlerts.overdueSchedules.some((w) => w.workflowId === workflow.id)).toBe(true);
      expect(aliceAlerts.delayedRuns.some((r) => r.workflowId === delayedWf.id)).toBe(true);
      expect(aliceAlerts.totalAttentionCount).toBeGreaterThanOrEqual(3);

      const aliceStatusRes = await fetch(`${bundle.baseUrl}/api/workspace/status`, {
        headers: { Cookie: alice.cookie },
      });
      expect(aliceStatusRes.status).toBe(200);
      const aliceStatus = (await aliceStatusRes.json()) as {
        attention: {
          interruptedRuns: number;
          failedRuns7d: number;
          overdueSchedules: number;
          totalAlerts: number;
        };
      };
      expect(aliceStatus.attention).toEqual({
        interruptedRuns: 1,
        failedRuns7d: 0,
        overdueSchedules: 1,
        expiringTokens: 0,
        totalAlerts: 2,
      });

      const bobAlertsRes = await fetch(`${bundle.baseUrl}/api/workspace/alerts`, {
        headers: { Cookie: bob.cookie },
      });
      const bobAlerts = (await bobAlertsRes.json()) as {
        interrupted: unknown[];
        overdueSchedules: unknown[];
        delayedRuns: unknown[];
      };
      expect(bobAlerts.interrupted).toHaveLength(0);
      expect(bobAlerts.overdueSchedules).toHaveLength(0);
      expect(bobAlerts.delayedRuns).toHaveLength(0);

      const bobStatusRes = await fetch(`${bundle.baseUrl}/api/workspace/status`, {
        headers: { Cookie: bob.cookie },
      });
      expect(bobStatusRes.status).toBe(200);
      const bobStatus = (await bobStatusRes.json()) as {
        attention: {
          interruptedRuns: number;
          failedRuns7d: number;
          overdueSchedules: number;
          totalAlerts: number;
        };
      };
      expect(bobStatus.attention).toEqual({
        interruptedRuns: 0,
        failedRuns7d: 0,
        overdueSchedules: 0,
        expiringTokens: 0,
        totalAlerts: 0,
      });
    } finally {
      await bundle.close();
    }
  });

  it('recovers failed workflow runs from the failed step with zero duplicate external writes', async () => {
    let slackCalls = 0;
    let statusCalls = 0;
    let failStatusStep = true;

    const bundle = await createTestServer({
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === 'https://slack.com/api/chat.postMessage') {
          slackCalls += 1;
          return Response.json({
            ok: true,
            channel: 'C123',
            ts: `1700001234.000${slackCalls}`,
            message: { text: 'Alert sent' },
          });
        }
        return new Response('Not found', { status: 404 });
      },
      remoteFetch: async (input) => {
        const url = String(input);
        if (url === 'https://status.example.test/ping') {
          statusCalls += 1;
          if (failStatusStep) {
            return new Response('Upstream unavailable', { status: 503 });
          }
          return Response.json({ healthy: true, check: statusCalls });
        }
        return new Response('Not found', { status: 404 });
      },
    });
    try {
      const alice = await registerTestUser(bundle.baseUrl, {
        email: `recover-${randomUUID()}@actionbridge.dev`,
        name: 'Alice',
        password: PASSWORD,
      });
      const bob = await registerTestUser(bundle.baseUrl, {
        email: `recover-bob-${randomUUID()}@actionbridge.dev`,
        name: 'Bob',
        password: PASSWORD,
      });

      const key = encryptSecret(
        'xoxb-test-only',
        buildConnectionAad(alice.userId, 'slack'),
        parseKeyringFromEnv(bundle.server.ctx.env)
      );
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: alice.userId,
        provider: 'slack',
        authMethod: 'bot_token',
        status: 'connected',
        scopes: [SLACK_SCOPE_CHANNELS_READ, SLACK_SCOPE_CHAT_WRITE],
        encryptedAccessToken: key.ciphertext,
        encryptionKeyVersion: key.keyVersion,
      });

      const aliceHeaders = {
        'Content-Type': 'application/json',
        Cookie: alice.cookie,
        'X-CSRF-Token': alice.csrfToken,
      };
      const bobHeaders = {
        'Content-Type': 'application/json',
        Cookie: bob.cookie,
        'X-CSRF-Token': bob.csrfToken,
      };

      const wfRes = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          name: 'Slack then check',
          triggerType: 'manual',
          retryPolicy: { maxAttempts: 1, backoffMs: 10, backoffType: 'fixed' },
          steps: [
            {
              id: 'notify',
              name: 'Send Slack notification',
              type: 'action',
              provider: 'slack',
              toolName: 'slack_send_message',
              allowAutomatedWrite: true,
              inputMapping: { channelId: 'C123', text: 'Deploy started' },
            },
            {
              id: 'check',
              name: 'Verify status endpoint',
              type: 'http',
              method: 'GET',
              url: 'https://status.example.test/ping',
            },
          ],
        }),
      });
      expect(wfRes.status).toBe(201);
      const { workflow } = (await wfRes.json()) as { workflow: { id: string } };

      const runRes = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/run`, {
        method: 'POST',
        headers: aliceHeaders,
        body: '{}',
      });
      expect(runRes.status).toBe(200);
      const { run } = (await runRes.json()) as { run: { id: string; status: string } };
      expect(run.status).toBe('failed');
      expect(slackCalls).toBe(1);
      expect(statusCalls).toBe(1);

      const historyRes = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/runs`, {
        headers: { Cookie: alice.cookie },
      });
      const history = (await historyRes.json()) as {
        runs: Array<{
          id: string;
          recovery?: {
            canRetryFailedSteps: boolean;
            succeededStepCount: number;
            failedStepId: string | null;
          };
        }>;
      };
      expect(history.runs[0]?.recovery).toMatchObject({
        canRetryFailedSteps: true,
        succeededStepCount: 1,
        failedStepId: 'check',
      });

      // Cross-tenant recovery attempt must return 404.
      const bobRecover = await fetch(
        `${bundle.baseUrl}/api/workflows/${workflow.id}/runs/${run.id}/recover`,
        {
          method: 'POST',
          headers: bobHeaders,
          body: JSON.stringify({ mode: 'retry_failed_steps' }),
        }
      );
      expect(bobRecover.status).toBe(404);

      // Now upstream check passes; recover failed step without replaying Slack write!
      failStatusStep = false;
      const recoverRes = await fetch(
        `${bundle.baseUrl}/api/workflows/${workflow.id}/runs/${run.id}/recover`,
        {
          method: 'POST',
          headers: aliceHeaders,
          body: JSON.stringify({ mode: 'retry_failed_steps' }),
        }
      );
      expect(recoverRes.status).toBe(200);
      const recovered = (await recoverRes.json()) as {
        resumed: boolean;
        run: { status: string };
      };
      expect(recovered.resumed).toBe(true);
      expect(recovered.run.status).toBe('succeeded');
      expect(slackCalls).toBe(1);
      expect(statusCalls).toBe(2);

      // Recovering a succeeded run or needs_review run must fail with 409.
      expect(
        (await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/runs/${run.id}/recover`, {
          method: 'POST',
          headers: aliceHeaders,
          body: JSON.stringify({ mode: 'retry_failed_steps' }),
        })).status
      ).toBe(409);

      // Create a second failed run to verify rerun_from_scratch confirmation and definition-change protection.
      failStatusStep = true;
      const run2Res = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/run`, {
        method: 'POST',
        headers: aliceHeaders,
        body: '{}',
      });
      const { run: run2 } = (await run2Res.json()) as { run: { id: string; status: string } };
      expect(run2.status).toBe('failed');
      expect(slackCalls).toBe(2);

      const unconfirmedRerun = await fetch(
        `${bundle.baseUrl}/api/workflows/${workflow.id}/runs/${run2.id}/recover`,
        {
          method: 'POST',
          headers: aliceHeaders,
          body: JSON.stringify({ mode: 'rerun_from_scratch' }),
        }
      );
      expect(unconfirmedRerun.status).toBe(400);

      failStatusStep = false;
      const confirmedRerun = await fetch(
        `${bundle.baseUrl}/api/workflows/${workflow.id}/runs/${run2.id}/recover`,
        {
          method: 'POST',
          headers: aliceHeaders,
          body: JSON.stringify({ mode: 'rerun_from_scratch', confirmRerunWithWrites: true }),
        }
      );
      expect(confirmedRerun.status).toBe(200);
      const rerunBody = (await confirmedRerun.json()) as { resumed: boolean; run: { status: string } };
      expect(rerunBody.resumed).toBe(false);
      expect(rerunBody.run.status).toBe('succeeded');
      expect(slackCalls).toBe(3);

      // Changing the workflow definition blocks retry_failed_steps on an earlier failed run.
      await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}`, {
        method: 'PATCH',
        headers: aliceHeaders,
        body: JSON.stringify({
          steps: [
            { id: 'check', name: 'Only check', type: 'http', method: 'GET', url: 'https://status.example.test/ping' },
          ],
        }),
      });
      const changedRecover = await fetch(
        `${bundle.baseUrl}/api/workflows/${workflow.id}/runs/${run2.id}/recover`,
        {
          method: 'POST',
          headers: aliceHeaders,
          body: JSON.stringify({ mode: 'retry_failed_steps' }),
        }
      );
      expect(changedRecover.status).toBe(409);

      // needs_review cannot be retried via /recover.
      await bundle.dbHandle.db
        .update(workflowRuns)
        .set({ status: 'needs_review' })
        .where(eq(workflowRuns.id, run2.id));
      const reviewRecover = await fetch(
        `${bundle.baseUrl}/api/workflows/${workflow.id}/runs/${run2.id}/recover`,
        {
          method: 'POST',
          headers: aliceHeaders,
          body: JSON.stringify({ mode: 'retry_failed_steps' }),
        }
      );
      expect(reviewRecover.status).toBe(409);
    } finally {
      await bundle.close();
    }
  });

  it('provides tenant-isolated live approval digests and sliding session restoration', async () => {
    const bundle = await createTestServer({
      fetchImpl: async (input) => {
        if (String(input) === 'https://slack.com/api/chat.postMessage') {
          return Response.json({ ok: true, channel: 'C123', ts: '1700001234.0001', message: { text: 'ok' } });
        }
        return new Response('Not found', { status: 404 });
      },
    });
    try {
      const alice = await registerTestUser(bundle.baseUrl, {
        email: `live-${randomUUID()}@actionbridge.dev`,
        name: 'Alice',
        password: PASSWORD,
      });
      const bob = await registerTestUser(bundle.baseUrl, {
        email: `live-bob-${randomUUID()}@actionbridge.dev`,
        name: 'Bob',
        password: PASSWORD,
      });

      const key = encryptSecret(
        'xoxb-test-only',
        buildConnectionAad(alice.userId, 'slack'),
        parseKeyringFromEnv(bundle.server.ctx.env)
      );
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: alice.userId,
        provider: 'slack',
        authMethod: 'bot_token',
        status: 'connected',
        scopes: [SLACK_SCOPE_CHANNELS_READ, SLACK_SCOPE_CHAT_WRITE],
        encryptedAccessToken: key.ciphertext,
        encryptionKeyVersion: key.keyVersion,
      });
      await bundle.dbHandle.db
        .update(toolPolicies)
        .set({ enabled: true })
        .where(eq(toolPolicies.userId, alice.userId));

      const live = async (cookie: string) =>
        (await (await fetch(`${bundle.baseUrl}/api/approvals/live`, { headers: { Cookie: cookie } })).json()) as {
          pendingActions: number;
          approvedActions: number;
          pendingWorkflows: number;
          digest: string;
        };

      const initialAlice = await live(alice.cookie);
      const initialBob = await live(bob.cookie);
      expect(initialAlice).toMatchObject({ pendingActions: 0, approvedActions: 0, pendingWorkflows: 0 });

      const approvalErr = await bundle.server.ctx.toolEngine
        .executeTool({
          userId: alice.userId,
          toolName: 'slack_send_message',
          rawArguments: { channelId: 'C123', text: 'Need approval' },
          source: 'explorer',
        })
        .catch((err) => err);
      expect(approvalErr).toMatchObject({ code: 'APPROVAL_REQUIRED' });
      const approvalId = approvalErr.metadata.approvalId as string;

      const pendingAlice = await live(alice.cookie);
      expect(pendingAlice.pendingActions).toBe(1);
      expect(pendingAlice.digest).not.toBe(initialAlice.digest);
      expect((await live(bob.cookie)).digest).toBe(initialBob.digest);

      await fetch(`${bundle.baseUrl}/api/approvals/${approvalId}/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: alice.cookie,
          'X-CSRF-Token': alice.csrfToken,
        },
        body: '{}',
      });

      const approvedAlice = await live(alice.cookie);
      expect(approvedAlice.pendingActions).toBe(0);
      expect(approvedAlice.approvedActions).toBe(1);
      expect(approvedAlice.digest).not.toBe(pendingAlice.digest);

      const [aliceOverviewRes, bobOverviewRes] = await Promise.all([
        fetch(`${bundle.baseUrl}/api/workspace/overview`, { headers: { Cookie: alice.cookie } }),
        fetch(`${bundle.baseUrl}/api/workspace/overview`, { headers: { Cookie: bob.cookie } }),
      ]);
      expect(aliceOverviewRes.status).toBe(200);
      expect(bobOverviewRes.status).toBe(200);
      const aliceOverview = (await aliceOverviewRes.json()) as {
        usage: { attempts: number; avgDurationMs: number | null };
      };
      const bobOverview = (await bobOverviewRes.json()) as {
        usage: { attempts: number; avgDurationMs: number | null };
      };
      expect(aliceOverview.usage.attempts).toBeGreaterThanOrEqual(1);
      expect(aliceOverview.usage.avgDurationMs).not.toBeNull();
      expect(Number.isInteger(aliceOverview.usage.avgDurationMs)).toBe(true);
      expect(aliceOverview.usage.avgDurationMs!).toBeGreaterThanOrEqual(0);
      expect(bobOverview.usage.attempts).toBe(0);
      expect(bobOverview.usage.avgDurationMs).toBeNull();

      // Sliding session extension when less than half of TTL remains.
      const halfwayPast = new Date(Date.now() + 2 * 3600_000);
      await bundle.dbHandle.db
        .update(sessions)
        .set({ expiresAt: halfwayPast })
        .where(eq(sessions.userId, alice.userId));

      const meRes = await fetch(`${bundle.baseUrl}/api/auth/me?view=identity`, {
        headers: { Cookie: alice.cookie },
      });
      expect(meRes.status).toBe(200);
      expect(meRes.headers.getSetCookie().some((c) => c.startsWith('ab_session='))).toBe(true);
      const [extendedSess] = await bundle.dbHandle.db
        .select()
        .from(sessions)
        .where(eq(sessions.userId, alice.userId));
      expect(extendedSess!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 100 * 3600_000);
    } finally {
      await bundle.close();
    }
  });

  it('keeps warm API p95 latency under 500 ms across common workspace reads', async () => {
    const bundle = await createTestServer();
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: `perf-${randomUUID()}@actionbridge.dev`,
        name: 'Perf',
        password: PASSWORD,
      });
      const headers = {
        'Content-Type': 'application/json',
        Cookie: user.cookie,
        'X-CSRF-Token': user.csrfToken,
      };
      for (let i = 0; i < 3; i++) {
        await fetch(`${bundle.baseUrl}/api/workflows`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: `Workflow ${i}`,
            triggerType: 'manual',
            steps: [{ id: 'fmt', name: 'Format', type: 'transform', outputTemplate: { n: i } }],
          }),
        });
      }

      const endpoints = [
        '/api/auth/me?view=identity',
        '/api/workspace/status',
        '/api/workspace/overview',
        '/api/workspace/alerts',
        '/api/integrations',
        '/api/workflows',
        '/api/approvals?status=pending',
        '/api/approvals/live',
        '/api/activity?limit=12&view=summary',
        '/health',
      ];

      // Warm pass
      for (const ep of endpoints) {
        const res = await fetch(bundle.baseUrl + ep, { headers: { Cookie: user.cookie } });
        expect(res.status).toBe(200);
      }

      const summary: Record<string, { p50: number; p95: number }> = {};
      for (const ep of endpoints) {
        const times: number[] = [];
        for (let i = 0; i < 20; i++) {
          const t0 = performance.now();
          const res = await fetch(bundle.baseUrl + ep, { headers: { Cookie: user.cookie } });
          expect(res.status).toBe(200);
          await res.arrayBuffer();
          times.push(Math.round((performance.now() - t0) * 100) / 100);
        }
        times.sort((a, b) => a - b);
        const p50 = times[Math.floor(times.length * 0.5)]!;
        const p95 = times[Math.max(0, Math.ceil(times.length * 0.95) - 1)]!;
        summary[ep] = { p50, p95 };
        expect(p95).toBeLessThan(500);
      }

      console.info('WARM_API_BENCHMARK', JSON.stringify(summary));

      const metricsRes = await bundle.server.app.inject({ method: 'GET', url: '/metrics' });
      expect(metricsRes.statusCode).toBe(200);
      expect(metricsRes.body).toContain('actionbridge_http_request_duration_ms_p95');
    } finally {
      await bundle.close();
    }
  });
});
