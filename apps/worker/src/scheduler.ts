import { and, eq, isNull, lte, or } from 'drizzle-orm';
import { workflows, type AppDatabase } from '@actionbridge/db';
import type { WorkflowEngine } from '@actionbridge/workflows';
import type { Logger } from 'pino';
import type { WorkflowQueueManager } from './queue.js';

export class WorkflowScheduler {
  lastSweepAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private sweep: Promise<number> | null = null;
  private stopping = false;

  constructor(private readonly options: {
    db: AppDatabase;
    workflowEngine: WorkflowEngine;
    queueManager: WorkflowQueueManager;
    logger: Logger;
  }) {}

  start(intervalMs = 30_000): void {
    if (this.timer) return;
    this.stopping = false;
    void this.sweepDueWorkflows();
    this.timer = setInterval(() => { void this.sweepDueWorkflows(); },intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.sweep;
  }

  sweepDueWorkflows(now: Date = new Date()): Promise<number> {
    if (this.stopping) return Promise.resolve(0);
    if (this.sweep) return this.sweep;
    this.sweep = this.scan(now).catch(() => {
      this.options.logger.error('Scheduled workflow sweep failed; persisted cursors will be retried.');
      return 0;
    }).finally(() => { this.sweep = null; });
    return this.sweep;
  }

  private async scan(now: Date): Promise<number> {
    const {db,workflowEngine,queueManager,logger} = this.options;
    const current = new Date(Math.floor(now.getTime()/60_000)*60_000);
    const scheduled = await db.select({id:workflows.id}).from(workflows).where(and(
      eq(workflows.enabled,true),eq(workflows.paused,false),eq(workflows.triggerType,'schedule'),
      or(isNull(workflows.nextRunAt),lte(workflows.nextRunAt,current)),
    ));
    let enqueued = 0;
    for (const wf of scheduled) {
      if (this.stopping) break;
      try {
        const runs = await workflowEngine.enqueueDueScheduledRuns(wf.id,now);
        enqueued += runs.length;
        // In Redis mode the committed rows are dispatched independently, even
        // when Redis is offline. Never execute provider calls in the scheduler.
        if (!queueManager.durableDispatchEnabled) {
          for (const {run,retryPolicy} of runs) await queueManager.enqueueRun({runId:run.id,workflowId:run.workflowId,userId:run.userId},retryPolicy);
        }
      } catch {
        logger.warn({workflowId:wf.id},'Scheduled workflow processing deferred.');
      }
    }
    this.lastSweepAt = Date.now();
    return enqueued;
  }
}
