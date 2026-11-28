import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { workflowRuns, workflowStepRuns } from '@actionbridge/db';
import { DurableWorkflowDispatcher } from '../../apps/worker/src/dispatcher.js';
import { WorkflowQueueManager } from '../../apps/worker/src/queue.js';
import { createTestServer, registerTestUser } from './helpers.js';

const databaseUrl = process.env.ACTIONBRIDGE_TEST_POSTGRES_URL;
const redisUrl = process.env.ACTIONBRIDGE_TEST_REDIS_URL;

describe('Durable workflow execution with real PostgreSQL and Redis', () => {
  it.skipIf(!databaseUrl || !redisUrl)('persists an API run before worker startup and executes it exactly once after dispatch', async () => {
    const bundle = await createTestServer({
      databaseUrl,
      queueDriver: 'redis',
      envOverrides: { QUEUE_DRIVER: 'redis', REDIS_URL: redisUrl! },
    });
    const logger = pino({ level: 'silent' });
    const queue = new WorkflowQueueManager({
      driver: 'redis', redisUrl, workflowEngine: bundle.server.ctx.workflowEngine, logger,
    });
    const dispatcher = new DurableWorkflowDispatcher(bundle.dbHandle.db, queue, logger);
    try {
      expect(bundle.dbHandle.dialect).toBe('postgres');
      const user = await registerTestUser(bundle.baseUrl, {
        email: `durable-${randomUUID()}@actionbridge.dev`, name: 'Durable services', password: 'StrongPassword123!',
      });
      const headers = { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken };
      const created = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST', headers, body: JSON.stringify({
          name: 'Durable PostgreSQL workflow', triggerType: 'manual',
          steps: [{ id: 'format', name: 'Format', type: 'transform', outputTemplate: { message: 'persisted' } }],
        }),
      });
      expect(created.status).toBe(201);
      const { workflow } = await created.json() as { workflow: { id: string } };
      const runResponse = await fetch(`${bundle.baseUrl}/api/workflows/${workflow.id}/run`, {
        method: 'POST', headers, body: '{}',
      });
      expect(runResponse.status).toBe(200);
      const { run } = await runResponse.json() as { run: { id: string; status: string; attempt: number } };
      expect(run.status).toBe('queued');
      expect(run.attempt).toBe(0);
      const readRun = async () => (await bundle.dbHandle.db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id)))[0];
      expect((await readRun())?.status).toBe('queued');
      // Queue is not initialized: persisted work must survive this dispatch failure.
      expect(await dispatcher.dispatchPending()).toBe(0);
      expect((await readRun())?.status).toBe('queued');
      await queue.startWorker();
      expect((await queue.checkHealth()).ok).toBe(true);
      expect(await dispatcher.dispatchPending()).toBeGreaterThanOrEqual(1);
      await expect.poll(async () => (await readRun())?.status, { timeout: 15_000 }).toBe('succeeded');
      expect((await readRun())?.attempt).toBe(1);
      expect(await dispatcher.dispatchPending()).toBe(0);
      const steps = await bundle.dbHandle.db.select().from(workflowStepRuns).where(eq(workflowStepRuns.workflowRunId, run.id));
      expect(steps).toHaveLength(1);
      expect(steps[0]?.status).toBe('succeeded');
      expect(steps[0]?.attempt).toBe(1);
    } finally {
      await dispatcher.stop();
      await queue.close();
      await bundle.close();
    }
  }, 60_000);
});
