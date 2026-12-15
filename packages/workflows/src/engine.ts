import { and, eq } from 'drizzle-orm';
import {
  workflows,
  workflowRuns,
  workflowStepRuns,
  type AppDatabase,
} from '@actionbridge/db';
import type { ToolExecutionEngine } from '@actionbridge/mcp-server';
import {
  AppError,
  redactSecrets,
  hashArguments,
  type WorkflowStep,
} from '@actionbridge/shared';
import { evaluateConditions } from './conditions.js';
import { resolveTemplateValue } from './template.js';
import { planScheduledOccurrences, type MissedSchedulePolicy } from './cron.js';

export type WorkflowRow = typeof workflows.$inferSelect;
export type WorkflowRunRow = typeof workflowRuns.$inferSelect;

export interface WorkflowExecutionResult {
  runId: string;
  workflowId: string;
  status: 'succeeded' | 'retrying' | 'failed' | 'needs_review' | 'reconciled';
  attempt: number;
  errorMessage?: string;
  stepOutputs: Record<string, unknown>;
}

function definitionHash(workflow: WorkflowRow): string {
  return hashArguments({ steps: workflow.steps, triggerType: workflow.triggerType, triggerConfig: workflow.triggerConfig, retryPolicy: workflow.retryPolicy });
}

export class WorkflowEngine {
  private readonly db: AppDatabase;
  private readonly toolEngine: ToolExecutionEngine;

  constructor(options: { db: AppDatabase; toolEngine: ToolExecutionEngine }) {
    this.db = options.db;
    this.toolEngine = options.toolEngine;
  }

  async enqueueRun(params: {
    workflow: WorkflowRow;
    triggerSource: string;
    triggerPayload: Record<string, unknown>;
    triggerEventId?: string;
  }): Promise<{ run: WorkflowRunRow; deduplicated: boolean }> {
    const [created] = await this.db
      .insert(workflowRuns)
      .values({
        workflowId: params.workflow.id,
        userId: params.workflow.userId,
        triggerSource: params.triggerSource,
        triggerEventId: params.triggerEventId ?? null,
        triggerPayload: params.triggerPayload,
        definitionHash: definitionHash(params.workflow),
        status: 'queued',
        attempt: 0,
      })
      .onConflictDoNothing({ target: [workflowRuns.workflowId, workflowRuns.triggerEventId] })
      .returning();

    if (created) return { run: created, deduplicated: false };
    if (params.triggerEventId != null) {
      const [existing] = await this.db.select().from(workflowRuns).where(and(
        eq(workflowRuns.workflowId, params.workflow.id),
        eq(workflowRuns.triggerEventId, params.triggerEventId),
      )).limit(1);
      if (existing) return { run: existing, deduplicated: true };
    }
    throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409, safeMessage: 'Run could not be enqueued.' });
  }

  // Lock the definition, create durable event records and advance the cursor
  // in one transaction. A failed transaction leaves the old cursor available
  // for recovery; stable event IDs prevent duplicates after an uncertain commit.
  async enqueueDueScheduledRuns(workflowId: string, now: Date): Promise<Array<{run: WorkflowRunRow; retryPolicy: WorkflowRow['retryPolicy']}>> {
    return this.db.transaction(async (tx) => {
      const [wf] = await tx.select().from(workflows).where(eq(workflows.id,workflowId)).for('update').limit(1);
      if (!wf || !wf.enabled || wf.paused || wf.triggerType !== 'schedule') return [];
      const cron = wf.triggerConfig?.cron;
      if (typeof cron !== 'string') return [];
      const requested = wf.triggerConfig?.missedPolicy;
      const policy: MissedSchedulePolicy = requested === 'run_latest' || requested === 'catch_up' ? requested : 'skip';
      const plan = planScheduledOccurrences(cron,wf.nextRunAt,now,policy);
      if (!plan || !plan.nextRunAt) return [];
      const created: Array<{run: WorkflowRunRow; retryPolicy: WorkflowRow['retryPolicy']}> = [];
      for (const occurrence of plan.due) {
        const scheduledAt = occurrence.toISOString();
        const [run] = await tx.insert(workflowRuns).values({
          workflowId: wf.id,
          userId: wf.userId,
          triggerSource: 'schedule',
          triggerEventId: 'schedule:' + wf.id + ':' + scheduledAt.slice(0,16),
          triggerPayload: { scheduledAt, cron, schedulingDelayMs: Math.max(0,now.getTime()-occurrence.getTime()), missedPolicy: policy },
          definitionHash: definitionHash(wf),
          status: 'queued',
          attempt: 0,
        }).onConflictDoNothing({target:[workflowRuns.workflowId,workflowRuns.triggerEventId]}).returning();
        if (run) created.push({run,retryPolicy:wf.retryPolicy});
      }
      await tx.update(workflows).set({nextRunAt:plan.nextRunAt}).where(eq(workflows.id,wf.id));
      return created;
    });
  }

  async executeRun(runId: string): Promise<WorkflowExecutionResult> {
    const [run] = await this.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.id, runId))
      .limit(1);

    if (!run) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: `Workflow run "${runId}" not found.`,
      });
    }

    const [workflow] = await this.db
      .select()
      .from(workflows)
      .where(and(eq(workflows.id, run.workflowId), eq(workflows.userId, run.userId)))
      .limit(1);

    if (!workflow) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Parent workflow not found.',
      });
    }

    if (run.status === 'succeeded' || run.status === 'failed' || run.status === 'needs_review' || run.status === 'reconciled') {
      return { runId: run.id, workflowId: workflow.id, status: run.status, attempt: run.attempt, errorMessage: run.errorMessage ?? undefined, stepOutputs: {} };
    }
    if (run.status === 'running') {
      throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409, safeMessage: 'Run is already claimed; interrupted runs require reconciliation.' });
    }
    if (!workflow.enabled || workflow.paused || !run.definitionHash || run.definitionHash !== definitionHash(workflow)) {
      const message = 'Workflow is disabled, paused, changed, or predates version protection. Start a new authorized run.';
      await this.db.update(workflowRuns).set({ status: 'failed', finishedAt: new Date(), errorMessage: message })
        .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, run.status), eq(workflowRuns.attempt, run.attempt)));
      return { runId: run.id, workflowId: workflow.id, status: 'failed', attempt: run.attempt, errorMessage: message, stepOutputs: {} };
    }

    const nextAttempt = run.attempt + 1;
    const maxAttempts = workflow.retryPolicy?.maxAttempts ?? 3;
    if (nextAttempt > maxAttempts) {
      const message = 'Workflow retry budget exhausted.';
      await this.db.update(workflowRuns).set({ status: 'failed', finishedAt: new Date(), errorMessage: message })
        .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, run.status), eq(workflowRuns.attempt, run.attempt)));
      return { runId: run.id, workflowId: workflow.id, status: 'failed', attempt: run.attempt, errorMessage: message, stepOutputs: {} };
    }

    const claimed = await this.db
      .update(workflowRuns)
      .set({
        status: 'running',
        attempt: nextAttempt,
        startedAt: run.startedAt ?? new Date(),
        heartbeatAt: new Date(),
        errorMessage: null,
      })
      .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, run.status), eq(workflowRuns.attempt, run.attempt)))
      .returning({ id: workflowRuns.id });
    if (!claimed.length) {
      throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409, safeMessage: 'Another worker already claimed this run.' });
    }

    // Fence further execution if the dispatcher has quarantined this attempt.
    const refreshClaim = async () => {
      const active = await this.db.update(workflowRuns).set({ heartbeatAt: new Date() })
        .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'running'), eq(workflowRuns.attempt, nextAttempt)))
        .returning({ id: workflowRuns.id });
      if (!active.length) throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409, safeMessage: 'Workflow execution claim is no longer active.' });
    };

    const existingSteps = await this.db
      .select()
      .from(workflowStepRuns)
      .where(eq(workflowStepRuns.workflowRunId, run.id));

    const existingByStepId = new Map(existingSteps.map((s) => [s.stepId, s]));
    const stepOutputs: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

    for (const prev of existingSteps) {
      if (prev.status === 'succeeded' && prev.outputSnapshot) {
        stepOutputs[prev.stepId] = prev.outputSnapshot;
      }
    }

    const steps = workflow.steps as WorkflowStep[];
    let skipNext = false;

    for (let index = 0; index < steps.length; index++) {
      const step = steps[index]!;
      await refreshClaim();

      if (skipNext) {
        skipNext = false;
        await this.upsertStepRun({
          workflowRunId: run.id,
          stepId: step.id,
          stepIndex: index,
          stepType: step.type,
          status: 'skipped',
          attempt: nextAttempt,
          idempotencyKey: `${run.id}:${step.id}`,
          inputSnapshot: {},
          outputSnapshot: { skipped: true },
          durationMs: 0,
        });
        continue;
      }

      // Idempotent resume: skip steps that already succeeded in an earlier attempt
      const priorStep = existingByStepId.get(step.id);
      if (priorStep && priorStep.status === 'succeeded') {
        stepOutputs[step.id] = priorStep.outputSnapshot ?? {};
        // Reapply the persisted branch decision on resume; otherwise a retry
        // can execute a previously skipped consequential action.
        if (step.type === 'condition' && priorStep.outputSnapshot?.passed === false) {
          if (step.onFalse === 'halt') break;
          if (step.onFalse === 'skip_next') skipNext = true;
        }
        continue;
      }

      const stepStarted = Date.now();
      const idempotencyKey = `${run.id}:${step.id}`;
      const context = {
        trigger: run.triggerPayload,
        steps: stepOutputs,
      };

      try {
        if (step.type === 'transform') {
          const resolved = resolveTemplateValue(step.outputTemplate, context) as Record<
            string,
            unknown
          >;
          const snapshot = { data: resolved };
          stepOutputs[step.id] = snapshot;

          await this.upsertStepRun({
            workflowRunId: run.id,
            stepId: step.id,
            stepIndex: index,
            stepType: 'transform',
            status: 'succeeded',
            attempt: (priorStep?.attempt ?? 0) + 1,
            idempotencyKey,
            inputSnapshot: redactSecrets(step.outputTemplate),
            outputSnapshot: redactSecrets(snapshot),
            durationMs: Date.now() - stepStarted,
          });
          continue;
        }

        if (step.type === 'condition') {
          const passed = evaluateConditions(step.rules, step.matchMode, context);
          const snapshot = { passed };
          stepOutputs[step.id] = snapshot;

          await this.upsertStepRun({
            workflowRunId: run.id,
            stepId: step.id,
            stepIndex: index,
            stepType: 'condition',
            status: 'succeeded',
            attempt: (priorStep?.attempt ?? 0) + 1,
            idempotencyKey,
            inputSnapshot: { rules: step.rules, matchMode: step.matchMode },
            outputSnapshot: snapshot,
            durationMs: Date.now() - stepStarted,
          });

          if (!passed) {
            if (step.onFalse === 'halt') {
              break;
            }
            if (step.onFalse === 'skip_next') {
              skipNext = true;
            }
          }
          continue;
        }

        // step.type === 'action'
        const resolvedInput = resolveTemplateValue(step.inputMapping, context) as Record<
          string,
          unknown
        >;

        if (!resolvedInput || typeof resolvedInput !== 'object' || Array.isArray(resolvedInput) ||
            Object.hasOwn(resolvedInput, '_approvalId') || Object.hasOwn(resolvedInput, '_idempotencyKey')) {
          throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Invalid workflow action mapping or reserved execution metadata.' });
        }
        const [latestDefinition] = await this.db.select().from(workflows)
          .where(and(eq(workflows.id, workflow.id), eq(workflows.userId, workflow.userId))).limit(1);
        if (!latestDefinition || !latestDefinition.enabled || latestDefinition.paused || definitionHash(latestDefinition) !== run.definitionHash) {
          throw new AppError({ code: 'FORBIDDEN', statusCode: 403, safeMessage: 'Workflow authorization changed; remaining actions are blocked.' });
        }
        await refreshClaim();
        const result = await this.toolEngine.executeTool({
          userId: workflow.userId,
          toolName: step.toolName,
          expectedProvider: step.provider,
          rawArguments: {
            ...resolvedInput,
            _idempotencyKey: idempotencyKey,
          },
          source: 'workflow',
          workflowRunId: run.id,
          workflowWriteAuthorized: step.allowAutomatedWrite === true,
        });

        await refreshClaim();
        const snapshot = { data: result.data };
        stepOutputs[step.id] = snapshot;

        await this.upsertStepRun({
          workflowRunId: run.id,
          stepId: step.id,
          stepIndex: index,
          stepType: 'action',
          status: 'succeeded',
          attempt: (priorStep?.attempt ?? 0) + 1,
          idempotencyKey,
          inputSnapshot: redactSecrets(resolvedInput),
          outputSnapshot: redactSecrets(snapshot) as Record<string, unknown>,
          durationMs: Date.now() - stepStarted,
        });
      } catch (err) {
        const message = err instanceof AppError ? err.safeMessage : err instanceof Error ? err.message : String(err);
        const retryable = err instanceof AppError ? err.retryable : true;
        const canRetry = retryable && nextAttempt < maxAttempts;

        await this.upsertStepRun({
          workflowRunId: run.id,
          stepId: step.id,
          stepIndex: index,
          stepType: step.type,
          status: 'failed',
          attempt: (priorStep?.attempt ?? 0) + 1,
          idempotencyKey,
          inputSnapshot: {},
          errorMessage: message,
          durationMs: Date.now() - stepStarted,
        });

        const finalStatus = canRetry ? 'retrying' : 'failed';
        await this.db
          .update(workflowRuns)
          .set({
            status: finalStatus,
            finishedAt: finalStatus === 'failed' ? new Date() : null,
            errorMessage: message,
          })
          .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'running'), eq(workflowRuns.attempt, nextAttempt)));

        return {
          runId: run.id,
          workflowId: workflow.id,
          status: finalStatus,
          attempt: nextAttempt,
          errorMessage: message,
          stepOutputs,
        };
      }
    }

    await refreshClaim();
    const now = new Date();
    const finished = await this.db
      .update(workflowRuns)
      .set({
        status: 'succeeded',
        finishedAt: now,
        errorMessage: null,
      })
      .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'running'), eq(workflowRuns.attempt, nextAttempt)))
      .returning({ id: workflowRuns.id });
    if (!finished.length) throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409, safeMessage: 'Workflow claim expired before completion.' });

    await this.db
      .update(workflows)
      .set({ lastRunAt: now, updatedAt: now })
      .where(eq(workflows.id, workflow.id));

    return {
      runId: run.id,
      workflowId: workflow.id,
      status: 'succeeded',
      attempt: nextAttempt,
      stepOutputs,
    };
  }

  private async upsertStepRun(params: {
    workflowRunId: string;
    stepId: string;
    stepIndex: number;
    stepType: 'action' | 'transform' | 'condition';
    status: string;
    attempt: number;
    idempotencyKey: string;
    inputSnapshot: Record<string, unknown>;
    outputSnapshot?: Record<string, unknown>;
    errorMessage?: string;
    durationMs: number;
  }) {
    await this.db
      .insert(workflowStepRuns)
      .values({
        workflowRunId: params.workflowRunId,
        stepId: params.stepId,
        stepIndex: params.stepIndex,
        stepType: params.stepType,
        status: params.status,
        attempt: params.attempt,
        idempotencyKey: params.idempotencyKey,
        inputSnapshot: params.inputSnapshot,
        outputSnapshot: params.outputSnapshot ?? null,
        errorMessage: params.errorMessage ?? null,
        durationMs: params.durationMs,
        finishedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [workflowStepRuns.workflowRunId, workflowStepRuns.stepId],
        set: {
          status: params.status,
          attempt: params.attempt,
          outputSnapshot: params.outputSnapshot ?? null,
          errorMessage: params.errorMessage ?? null,
          durationMs: params.durationMs,
          finishedAt: new Date(),
        },
      });
  }
}
