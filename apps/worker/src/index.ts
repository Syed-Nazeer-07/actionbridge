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
  const logger = pino({
    level: process.env.LOG_LEVEL ?? 'info',
    redact: ['*.token', '*.accessToken', '*.refreshToken', '*.password'],
  });

  const dbHandle = await createDatabase();
  if (process.env.ACTIONBRIDGE_HOSTED_WORKER === '1') await verifyMigrations(dbHandle);
  else await runMigrations(dbHandle);

  const registry = createDefaultProviderRegistry();
  const toolEngine = new ToolExecutionEngine({
    db: dbHandle.db,
    registry,
  });
  const workflowEngine = new WorkflowEngine({
    db: dbHandle.db,
    toolEngine,
  });

  const queueManager = new WorkflowQueueManager({
    driver: process.env.QUEUE_DRIVER === 'memory' ? 'memory' : 'redis',
    redisUrl: process.env.REDIS_URL,
    workflowEngine,
    logger,
  });

  await queueManager.startWorker();
  const dispatcher = new DurableWorkflowDispatcher(dbHandle.db, queueManager, logger);
  if (queueManager.durableDispatchEnabled) dispatcher.start();

  const scheduler = new WorkflowScheduler({
    db: dbHandle.db,
    workflowEngine,
    queueManager,
    logger,
  });
  scheduler.start(30_000);
  const stopCleanup = scheduleCleanup(dbHandle.db, logger);

  const pulse = queueManager.durableDispatchEnabled ? setInterval(() => {
    void queueManager.heartbeat(dispatcher.lastSweepAt, scheduler.lastSweepAt)
      .catch(() => logger.warn('Worker heartbeat unavailable'));
  }, 10_000) : undefined;

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down ActionBridge worker');
    clearInterval(pulse);
    stopCleanup();
    await scheduler.stop();
    await dispatcher.stop();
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
