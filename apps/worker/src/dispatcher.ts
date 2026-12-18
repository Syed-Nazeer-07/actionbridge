import { and, asc, eq, gt, inArray, isNull, lt, or } from 'drizzle-orm';
import { workflowRuns, workflowStepRuns, workflows, type AppDatabase } from '@actionbridge/db';
import type { Logger } from 'pino';
import type { WorkflowJobPayload } from './queue.js';

interface DispatchQueue {
  getJobState(runId: string, generation?: number): Promise<string | undefined>;
  enqueueRun(payload: WorkflowJobPayload, options?: { maxAttempts?: number; backoffMs?: number; backoffType?: 'fixed' | 'exponential' }): Promise<void>;
}

// The committed run row is the durable dispatch record. Stable BullMQ job IDs
// make repeated submission safe even across multiple worker processes.
export class DurableWorkflowDispatcher {
  private timer: NodeJS.Timeout | null = null;
  private sweep: Promise<number> | null = null;
  private cursor: string | undefined;
  private reviewCursor: string | undefined;
  private stopped = false;

  constructor(private readonly db: AppDatabase, private readonly queue: DispatchQueue, private readonly logger: Logger) {}

  start(intervalMs = 5_000): void {
    if (this.timer) return;
    this.stopped = false;
    void this.dispatchPending();
    this.timer = setInterval(() => { void this.dispatchPending(); }, intervalMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.sweep;
  }

  dispatchPending(): Promise<number> {
    if (this.stopped) return Promise.resolve(0);
    if (this.sweep) return this.sweep;
    this.sweep = this.scan().catch(() => {
      this.logger.warn('Durable workflow dispatch sweep failed; pending rows remain available for recovery');
      return 0;
    }).finally(() => { this.sweep = null; });
    return this.sweep;
  }

  private async quarantineInterrupted(): Promise<void> {
    const cutoff = new Date(Date.now() - 15 * 60_000);
    const stale = or(lt(workflowRuns.heartbeatAt, cutoff), and(isNull(workflowRuns.heartbeatAt), lt(workflowRuns.startedAt, cutoff)));
    const rows = await this.db.select().from(workflowRuns).where(and(
      eq(workflowRuns.status, 'running'), stale,
      this.reviewCursor ? gt(workflowRuns.id, this.reviewCursor) : undefined,
    )).orderBy(asc(workflowRuns.id)).limit(100);
    this.reviewCursor = rows.length === 100 ? rows[99]?.id : undefined;
    for (const run of rows) {
      try {
        const state = await this.queue.getJobState(run.id,run.dispatchGeneration);
        if (state && state !== 'unknown' && state !== 'completed' && state !== 'failed') continue;
        // An old heartbeat plus a missing/terminal queue job is evidence of
        // uncertainty, not proof that an external action did not occur.
        await this.db.update(workflowRuns).set({
          status: 'needs_review', finishedAt: new Date(),
          errorMessage: 'Execution was interrupted. Inspect provider-side effects before recording a reconciliation.',
        }).where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'running'), eq(workflowRuns.attempt, run.attempt), stale));
      } catch {
        this.logger.warn({ runId: run.id }, 'Interrupted workflow inspection deferred');
      }
    }
  }

  private async expirePendingApprovals():Promise<void> {
    const now = new Date();
    const expired = await this.db.select({runId:workflowRuns.id,stepId:workflowStepRuns.id}).from(workflowRuns)
      .innerJoin(workflowStepRuns,eq(workflowStepRuns.workflowRunId,workflowRuns.id))
      .where(and(eq(workflowRuns.status,'awaiting_approval'),eq(workflowStepRuns.status,'awaiting_approval'),lt(workflowStepRuns.approvalExpiresAt,now))).limit(100);
    for (const row of expired) await this.db.transaction(async tx=>{
      const [run]=await tx.select({id:workflowRuns.id,status:workflowRuns.status}).from(workflowRuns).where(eq(workflowRuns.id,row.runId)).for('update').limit(1);
      if (!run || run.status!=='awaiting_approval') return;
      const [step]=await tx.update(workflowStepRuns).set({status:'approval_expired',approvalDecidedAt:now,finishedAt:now,errorMessage:'Workflow approval expired.'})
        .where(and(eq(workflowStepRuns.id,row.stepId),eq(workflowStepRuns.status,'awaiting_approval'),lt(workflowStepRuns.approvalExpiresAt,now))).returning({id:workflowStepRuns.id});
      if (step) await tx.update(workflowRuns).set({status:'failed',finishedAt:now,errorMessage:'Workflow approval expired.'}).where(eq(workflowRuns.id,run.id));
    });
  }

  private async scan(): Promise<number> {
    await this.quarantineInterrupted();
    await this.expirePendingApprovals();
    const candidates = await this.db.select({ run: workflowRuns, policy: workflows.retryPolicy })
      .from(workflowRuns)
      .innerJoin(workflows, and(eq(workflowRuns.workflowId, workflows.id), eq(workflowRuns.userId, workflows.userId)))
      .where(and(inArray(workflowRuns.status, ['queued', 'retrying']), this.cursor ? gt(workflowRuns.id, this.cursor) : undefined))
      .orderBy(asc(workflowRuns.id)).limit(100);
    // Rotate through the whole pending set, not just the first hundred rows.
    this.cursor = candidates.length === 100 ? candidates[99]?.run.id : undefined;
    let count = 0;
    for (const { run, policy } of candidates) {
      try {
        const state = await this.queue.getJobState(run.id,run.dispatchGeneration);
        if (state === 'completed' || state === 'failed') {
          // Do not replay a terminal queue job: its external outcome may be ambiguous.
          await this.db.update(workflowRuns).set({
            status: 'needs_review', finishedAt: new Date(),
            errorMessage: 'Queue job ended without a terminal database record; reconcile external effects before starting a new run.',
          }).where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, run.status), eq(workflowRuns.attempt, run.attempt)));
          continue;
        }
        if (state && state !== 'unknown') continue;
        const remaining = policy.maxAttempts + run.dispatchGeneration - run.attempt;
        if (remaining <= 0) {
          await this.db.update(workflowRuns).set({
            status: 'failed', finishedAt: new Date(), errorMessage: 'Workflow retry budget exhausted.',
          }).where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, run.status), eq(workflowRuns.attempt, run.attempt)));
          continue;
        }
        // Missing queued jobs can safely be recovered. Retrying jobs have already
        // recorded an explicitly retryable failure; preserve the remaining budget.
        await this.queue.enqueueRun({ runId: run.id, dispatchGeneration:run.dispatchGeneration, workflowId: run.workflowId, userId: run.userId }, {
          maxAttempts: remaining, backoffMs: policy.backoffMs, backoffType: policy.backoffType,
        });
        count += 1;
      } catch {
        this.logger.warn({ runId: run.id }, 'Workflow dispatch deferred');
      }
    }
    return count;
  }
}
