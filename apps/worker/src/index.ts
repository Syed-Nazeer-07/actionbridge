import { pino } from 'pino';
import { createDatabase, runMigrations, verifyMigrations } from '@actionbridge/db';
import { ToolExecutionEngine } from '@actionbridge/mcp-server/execution-engine';
import { createDefaultProviderRegistry } from '@actionbridge/providers';
import { WorkflowEngine } from '@actionbridge/workflows';
import { WorkflowQueueManager } from './queue.js';
import { WorkflowScheduler } from './scheduler.js';
import { DurableWorkflowDispatcher } from './dispatcher.js';
import { scheduleCleanup } from './cleanup.js';

async function main() {
  const processStart = performance.now();
  const startedAt = Date.now();
  const restarts = Math.max(0, Number.parseInt(process.env.ACTIONBRIDGE_WORKER_RESTARTS ?? '0', 10) || 0);
  const logger = pino({
    level: process.env.LOG_LEVEL ?? 'info',
    redact: ['*.token', '*.accessToken', '*.refreshToken', '*.password'],
  });

  const dbStarted = performance.now();
  const dbHandle = await createDatabase();
  if (process.env.ACTIONBRIDGE_HOSTED_WORKER === '1') await verifyMigrations(dbHandle);
  else await runMigrations(dbHandle);
  const dbMs = Math.round(performance.now() - dbStarted);

  const registry = createDefaultProviderRegistry();
  const toolEngine = new ToolExecutionEngine({
    db: dbHandle.db,
    registry,
  });
  const workflowEngine = new WorkflowEngine({
    db: dbHandle.db,
    toolEngine,
  });

  let dispatcher: DurableWorkflowDispatcher | undefined;
  let scheduler: WorkflowScheduler | undefined;

  const queueStarted = performance.now();
  const queueManager = new WorkflowQueueManager({
    driver: process.env.QUEUE_DRIVER === 'memory' ? 'memory' : 'redis',
    redisUrl: process.env.REDIS_URL,
    workflowEngine,
    logger,
    onRedisReady: () => {
      if (dispatcher && scheduler) {
        void queueManager
          .heartbeat(dispatcher.lastSweepAt, scheduler.lastSweepAt, { startedAt, restarts })
          .catch(() => logger.warn('Worker heartbeat unavailable'));
      }
    },
  });

  await queueManager.startWorker();
  const queueMs = Math.round(performance.now() - queueStarted);

  dispatcher = new DurableWorkflowDispatcher(dbHandle.db, queueManager, logger, {
    notices: toolEngine.notices,
  });
  scheduler = new WorkflowScheduler({
    db: dbHandle.db,
    workflowEngine,
    queueManager,
    logger,
  });

  const sweepStarted = performance.now();
  if (queueManager.durableDispatchEnabled) dispatcher.start();
  scheduler.start(30_000);
  await Promise.allSettled([
    ...(queueManager.durableDispatchEnabled ? [dispatcher.dispatchPending()] : []),
    scheduler.sweepDueWorkflows(),
  ]);
  const initialSweepMs = Math.round(performance.now() - sweepStarted);
  const stopCleanup = scheduleCleanup(dbHandle.db, logger);

  if (queueManager.durableDispatchEnabled) {
    await queueManager
      .heartbeat(dispatcher.lastSweepAt, scheduler.lastSweepAt, { startedAt, restarts })
      .catch(() => logger.warn('Initial worker heartbeat unavailable'));
  }

  const pulse = queueManager.durableDispatchEnabled ? setInterval(() => {
    void queueManager.heartbeat(dispatcher!.lastSweepAt, scheduler!.lastSweepAt, { startedAt, restarts })
      .catch(() => logger.warn('Worker heartbeat unavailable'));
  }, 5_000) : undefined;
  pulse?.unref();

  logger.info(
    {
      startupMs: Math.round(performance.now() - processStart),
      dbMs,
      queueMs,
      initialSweepMs,
      restarts,
      durableDispatchEnabled: queueManager.durableDispatchEnabled,
    },
    'ActionBridge worker ready'
  );
  if (process.send) {
    process.send('actionbridge-worker-ready', () => {
      if (process.connected) process.disconnect();
    });
  }

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down ActionBridge worker');
    clearInterval(pulse);
    stopCleanup();
    await scheduler!.stop();
    await dispatcher!.stop();
    await queueManager.close();
    await dbHandle.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Worker fatal error:', err);
  process.exit(1);
});
