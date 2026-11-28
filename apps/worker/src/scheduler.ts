import { and, eq } from 'drizzle-orm';
import { workflows, type AppDatabase } from '@actionbridge/db';
import { matchesCronExpression, type WorkflowEngine } from '@actionbridge/workflows';
import type { Logger } from 'pino';
import type { WorkflowQueueManager } from './queue.js';

export class WorkflowScheduler {
  private readonly db: AppDatabase;
  private readonly workflowEngine: WorkflowEngine;
  private readonly queueManager: WorkflowQueueManager;
  private readonly logger: Logger;
  private timer: NodeJS.Timeout | null = null;
  private runningSweep = false;

  constructor(options: {
    db: AppDatabase;
    workflowEngine: WorkflowEngine;
    queueManager: WorkflowQueueManager;
    logger: Logger;
  }) {
    this.db = options.db;
    this.workflowEngine = options.workflowEngine;
    this.queueManager = options.queueManager;
    this.logger = options.logger;
  }

  start(intervalMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.sweepDueWorkflows(new Date());
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async sweepDueWorkflows(now: Date = new Date()): Promise<number> {
    if (this.runningSweep) return 0;
    this.runningSweep = true;
    let enqueued = 0;

    try {
      const scheduled = await this.db
        .select()
        .from(workflows)
        .where(
          and(
            eq(workflows.enabled, true),
            eq(workflows.paused, false),
            eq(workflows.triggerType, 'schedule')
          )
        );

      const minuteBucket = now.toISOString().slice(0, 16); // YYYY-MM-DDTHH:mm

      for (const wf of scheduled) {
        const cronExpr =
          typeof wf.triggerConfig?.cron === 'string' ? wf.triggerConfig.cron : '';
        if (!cronExpr || !matchesCronExpression(cronExpr, now)) {
          continue;
        }

        const eventId = `schedule:${wf.id}:${minuteBucket}`;
        const { run, deduplicated } = await this.workflowEngine.enqueueRun({
          workflow: wf,
          triggerSource: 'schedule',
          triggerEventId: eventId,
          triggerPayload: {
            scheduledAt: now.toISOString(),
            cron: cronExpr,
          },
        });

        if (!deduplicated) {
          enqueued += 1;
          // In Redis mode the durable dispatcher owns queue submission.
          if (this.queueManager.durableDispatchEnabled) continue;
          await this.queueManager.enqueueRun(
            {
              runId: run.id,
              workflowId: wf.id,
              userId: wf.userId,
            },
            {
              maxAttempts: wf.retryPolicy?.maxAttempts,
              backoffMs: wf.retryPolicy?.backoffMs,
            }
          );
        }
      }
    } catch (err) {
      this.logger.error({ err }, 'Scheduled workflow sweep failed');
    } finally {
      this.runningSweep = false;
    }

    return enqueued;
  }
}
