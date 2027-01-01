import { and, eq, gt, inArray, ne, or } from 'drizzle-orm';
import {
  workflows,
  workflowRuns,
  workflowStepRuns,
  type AppDatabase,
} from '@actionbridge/db';
import type { ToolExecutionEngine } from '@actionbridge/mcp-server';
import { httpToolName } from '@actionbridge/mcp-server/http-tool';
import {
  AppError,
  redactSecrets,
  hashArguments,
  type WorkflowStep,
  type WorkflowActionStep,
  type WorkflowHttpStep,
} from '@actionbridge/shared';
import { evaluateConditions } from './conditions.js';
import { getByPath, resolveTemplateValue, resolveUrlTemplate } from './template.js';
import { planScheduledOccurrences, type MissedSchedulePolicy } from './cron.js';

export type WorkflowRow = typeof workflows.$inferSelect;
export type WorkflowRunRow = typeof workflowRuns.$inferSelect;

export interface WorkflowExecutionResult {
  runId: string;
  workflowId: string;
  status: 'succeeded' | 'retrying' | 'failed' | 'needs_review' | 'reconciled' | 'awaiting_approval' | 'superseded';
  attempt: number;
  errorMessage?: string;
  stepOutputs: Record<string, unknown>;
}

export function getWorkflowDefinitionHash(workflow: WorkflowRow): string {
  // The incoming web address and saved version snapshots are not part of the active execution hash.
  const { hookHash: _hash, hookCreatedAt: _created, _versions: _versions, ...triggerConfig } = workflow.triggerConfig ?? {};
  return hashArguments({ steps: workflow.steps, triggerType: workflow.triggerType, triggerConfig, retryPolicy: workflow.retryPolicy });
}

export interface RunRecoveryInfo {
  canRetryFailedSteps: boolean;
  canRerunFromScratch: boolean;
  canReconcile: boolean;
  requiresWriteConfirmation: boolean;
  succeededStepCount: number;
  failedStepId: string | null;
  reason: string | null;
}

export function getRunRecoveryInfo(
  workflow: WorkflowRow,
  run: WorkflowRunRow,
  steps: Array<{ stepId: string; status: string; approvalConsumedAt: Date | null }>
): RunRecoveryInfo {
  const hasAutomatedWrites = (workflow.steps as WorkflowStep[]).some(
    (s) => (s.type === 'action' || s.type === 'http') && s.allowAutomatedWrite === true
  );
  const succeededStepCount = steps.filter((s) => s.status === 'succeeded').length;
  const failedStepId = steps.find((s) => s.status === 'failed')?.stepId ?? null;

  if (run.status === 'needs_review') {
    return {
      canRetryFailedSteps: false,
      canRerunFromScratch: false,
      canReconcile: true,
      requiresWriteConfirmation: hasAutomatedWrites,
      succeededStepCount,
      failedStepId,
      reason: 'Inspect external effects before recording reconciliation.',
    };
  }
  if (run.status !== 'failed') {
    return {
      canRetryFailedSteps: false,
      canRerunFromScratch: false,
      canReconcile: false,
      requiresWriteConfirmation: hasAutomatedWrites,
      succeededStepCount,
      failedStepId,
      reason: null,
    };
  }
  if (!workflow.enabled || workflow.paused) {
    return {
      canRetryFailedSteps: false,
      canRerunFromScratch: false,
      canReconcile: false,
      requiresWriteConfirmation: hasAutomatedWrites,
      succeededStepCount,
      failedStepId,
      reason: 'Enable and unpause the workflow to recover.',
    };
  }
  const matchesDefinition = Boolean(run.definitionHash && run.definitionHash === getWorkflowDefinitionHash(workflow));
  const hasAmbiguousStep = steps.some(
    (s) => s.status === 'executing' || (s.approvalConsumedAt != null && s.status !== 'succeeded')
  );
  const canRetryFailedSteps = matchesDefinition && !hasAmbiguousStep;
  const reason = !matchesDefinition
    ? 'Workflow definition changed after this run; re-run from start instead.'
    : hasAmbiguousStep
      ? 'A write step may have executed; verify external effects instead of retrying.'
      : null;

  return {
    canRetryFailedSteps,
    canRerunFromScratch: true,
    canReconcile: false,
    requiresWriteConfirmation: hasAutomatedWrites,
    succeededStepCount,
    failedStepId,
    reason,
  };
}

function definitionHash(workflow: WorkflowRow): string {
  return getWorkflowDefinitionHash(workflow);
}

/** The tool call a step will make, with variables filled in. */
function resolveCall(step: WorkflowActionStep | WorkflowHttpStep, context: Record<string, unknown>) {
  if (step.type === 'http') {
    return {
      provider: 'http' as const,
      toolName: httpToolName(step.method),
      input: {
        url: resolveUrlTemplate(step.url, context),
        ...(step.method !== 'GET' && step.body !== undefined ? { body: resolveTemplateValue(step.body, context) } : {}),
        ...(step.useKey ? { useKey: true } : {}),
      } as Record<string, unknown>,
    };
  }
  return {
    provider: step.provider,
    toolName: step.toolName,
    input: resolveTemplateValue(step.inputMapping, context) as Record<string, unknown>,
  };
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
      if (plan.missedCount > 0) {
        this.toolEngine.notices.notifyAlert(wf.userId, {
          kind: 'missed',
          title: wf.name,
          detail: `${plan.missedCount} scheduled execution${plan.missedCount === 1 ? '' : 's'} missed (policy: ${policy}).`,
          page: 'workflows',
        });
      }
      const maxDelayMs = created.reduce(
        (max, item) => Math.max(max, Number(item.run.triggerPayload?.schedulingDelayMs ?? 0)),
        0
      );
      if (maxDelayMs > 5 * 60_000) {
        this.toolEngine.notices.notifyAlert(wf.userId, {
          kind: 'delayed',
          title: wf.name,
          detail: `Scheduled execution delayed by ${Math.round(maxDelayMs / 60_000)} min.`,
          page: 'workflows',
        });
      }
      return created;
    });
  }

  // Approve/decline only the currently waiting step on an owned run. The
  // committed run status and generation jointly authorize a new dispatch.
  async decideRunApproval(params:{runId:string;workflowId:string;userId:string;stepId:string;decision:'approve'|'deny'}):Promise<WorkflowRunRow> {
    return this.db.transaction(async tx=>{
      const [run] = await tx.select().from(workflowRuns).where(and(
        eq(workflowRuns.id,params.runId),eq(workflowRuns.workflowId,params.workflowId),eq(workflowRuns.userId,params.userId)
      )).for('update').limit(1);
      if (!run) throw new AppError({code:'NOT_FOUND',statusCode:404,safeMessage:'Workflow run not found.'});
      if (run.status !== 'awaiting_approval') throw new AppError({code:'IDEMPOTENCY_CONFLICT',statusCode:409,safeMessage:'This run is not waiting for approval.'});
      const [step] = await tx.select().from(workflowStepRuns).where(and(eq(workflowStepRuns.workflowRunId,run.id),eq(workflowStepRuns.stepId,params.stepId),eq(workflowStepRuns.status,'awaiting_approval'))).for('update').limit(1);
      if (!step || !step.approvalExpiresAt || !step.approvalHash) throw new AppError({code:'IDEMPOTENCY_CONFLICT',statusCode:409,safeMessage:'The requested approval is not pending.'});
      const [workflow] = await tx.select().from(workflows).where(and(eq(workflows.id,run.workflowId),eq(workflows.userId,run.userId))).limit(1);
      const now = new Date();
      const expired = step.approvalExpiresAt <= now;
      const changed = !workflow || !workflow.enabled || workflow.paused || definitionHash(workflow) !== run.definitionHash;
      const approved = params.decision === 'approve' && !expired && !changed;
      const message = expired ? 'Workflow approval expired.' : params.decision==='deny' ? 'Workflow approval declined.' : 'Workflow authorization changed; start a new run.';
      await tx.update(workflowStepRuns).set({
        status:approved?'approval_granted':expired?'approval_expired':'approval_denied',
        approvalDecidedAt:now,errorMessage:approved?null:message,finishedAt:approved?null:now,
      }).where(eq(workflowStepRuns.id,step.id));
      const [updated] = await tx.update(workflowRuns).set({
        status:approved?'queued':'failed',dispatchGeneration:run.dispatchGeneration+(approved?1:0),
        errorMessage:approved?null:message,finishedAt:approved?null:now,heartbeatAt:null,
      }).where(eq(workflowRuns.id,run.id)).returning();
      return updated!;
    });
  }

  async executeRun(runId: string, dispatchGeneration=0): Promise<WorkflowExecutionResult> {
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

    if (run.dispatchGeneration !== dispatchGeneration) {
      return {runId:run.id,workflowId:workflow.id,status:'superseded',attempt:run.attempt,stepOutputs:{}};
    }
    if (run.status === 'awaiting_approval') {
      return {runId:run.id,workflowId:workflow.id,status:'awaiting_approval',attempt:run.attempt,stepOutputs:{}};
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
    const maxAttempts = (workflow.retryPolicy?.maxAttempts ?? 3) + run.dispatchGeneration;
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
      .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, run.status), eq(workflowRuns.attempt, run.attempt),eq(workflowRuns.dispatchGeneration,dispatchGeneration)))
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

    const heartbeatTimer = setInterval(() => {
      void this.db.update(workflowRuns).set({ heartbeatAt: new Date() })
        .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'running'), eq(workflowRuns.attempt, nextAttempt)))
        .catch(() => undefined);
    }, 15_000);
    heartbeatTimer.unref?.();

    try {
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
        let idempotencyKey = `${run.id}:${step.id}`;
        const context = {
          trigger: run.triggerPayload,
          steps: stepOutputs,
        };

        let approvedWriteStarted = false;
        let writeMayHaveExecuted = false;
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

          // step.type === 'action' or 'http'
          const { input: resolvedInput, toolName, provider } = resolveCall(step, context);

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
          if (step.type === 'action' && step.deduplicateBy && run.triggerSource === 'schedule') {
            const source = getByPath(context, step.deduplicateBy);
            if ((typeof source !== 'string' || !source.trim()) && !Number.isSafeInteger(source)) {
              throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400,
                safeMessage: 'Missing source item ID. No scheduled write was sent.' });
            }
            idempotencyKey = 'source:' + hashArguments({
              workflowId: workflow.id, stepId: step.id, provider, toolName, source,
            });
            // Serialize only the reservation. Never hold a DB lock across provider I/O.
            const duplicate = await this.db.transaction(async tx => {
              await tx.select({ id: workflows.id }).from(workflows)
                .where(eq(workflows.id, workflow.id)).for('update');
              const [other] = await tx.select({ id: workflowStepRuns.id }).from(workflowStepRuns)
                .innerJoin(workflowRuns, eq(workflowRuns.id, workflowStepRuns.workflowRunId))
                .where(and(
                  eq(workflowRuns.workflowId, workflow.id), eq(workflowRuns.userId, run.userId),
                  ne(workflowRuns.id, run.id), eq(workflowStepRuns.idempotencyKey, idempotencyKey),
                  ne(workflowStepRuns.status, 'skipped'),
                  or(eq(workflowStepRuns.status, 'succeeded'),
                    inArray(workflowRuns.status, ['running','queued','retrying','awaiting_approval','needs_review','reconciled']))
                )).limit(1);
              if (other) return true;
              await tx.insert(workflowStepRuns).values({
                workflowRunId: run.id, stepId: step.id, stepIndex: index, stepType: step.type,
                status: 'reserved', attempt: nextAttempt, idempotencyKey,
                inputSnapshot: redactSecrets(resolvedInput),
              }).onConflictDoUpdate({
                target: [workflowStepRuns.workflowRunId, workflowStepRuns.stepId],
                set: { idempotencyKey },
              });
              return false;
            });
            if (duplicate) {
              const skipped = { skipped: true, reason: 'Source item already handled or pending review' };
              await this.upsertStepRun({
                workflowRunId: run.id, stepId: step.id, stepIndex: index, stepType: step.type,
                status: 'skipped', attempt: nextAttempt, idempotencyKey,
                inputSnapshot: {}, outputSnapshot: skipped, durationMs: Date.now() - stepStarted,
              });
              stepOutputs[step.id] = skipped;
              // Downstream steps may rely on the missing write receipt.
              break;
            }
          }
          let approvedHash: string | undefined;
          if (step.requireRunApproval === true) {
            if (step.allowAutomatedWrite === true) throw new AppError({code:'FORBIDDEN',statusCode:403,safeMessage:'Conflicting workflow write approval modes.'});
            const approval = await this.toolEngine.prepareWorkflowApproval({userId:workflow.userId,toolName,expectedProvider:provider,rawArguments:resolvedInput});
            if (priorStep?.approvalConsumedAt) {
              approvedWriteStarted = true;
              throw new AppError({code:'IDEMPOTENCY_CONFLICT',statusCode:409,safeMessage:'A previously consumed approval cannot be replayed.'});
            }
            if (priorStep?.approvalHash) {
              if (priorStep.status !== 'approval_granted' || priorStep.approvalHash !== approval.argumentsHash ||
                  !priorStep.approvalExpiresAt || priorStep.approvalExpiresAt <= new Date()) {
                throw new AppError({code:'APPROVAL_INVALID',statusCode:403,safeMessage:'Workflow approval expired, changed or is not granted. No action was executed.'});
              }
              // One-use authorization, separate from automated retry semantics.
              const [consumed] = await this.db.update(workflowStepRuns).set({
                approvalConsumedAt:new Date(),status:'executing',
              }).where(and(eq(workflowStepRuns.id,priorStep.id),eq(workflowStepRuns.status,'approval_granted'),gt(workflowStepRuns.approvalExpiresAt,new Date()))).returning({id:workflowStepRuns.id});
              if (!consumed) throw new AppError({code:'APPROVAL_INVALID',statusCode:403,safeMessage:'Workflow approval was already consumed or expired.'});
              approvedWriteStarted = true;
              approvedHash = approval.argumentsHash;
            } else {
              // This transaction freezes the exact preview and marks the durable
              // run waiting. No provider request is made before it commits.
              const expiresAt = new Date(Date.now()+10*60_000);
              await this.db.transaction(async tx=>{
                const [waiting] = await tx.update(workflowRuns).set({
                  status:'awaiting_approval',errorMessage:'Waiting for human approval.',heartbeatAt:null,
                }).where(and(eq(workflowRuns.id,run.id),eq(workflowRuns.status,'running'),eq(workflowRuns.attempt,nextAttempt),eq(workflowRuns.dispatchGeneration,dispatchGeneration))).returning({id:workflowRuns.id});
                if (!waiting) throw new AppError({code:'IDEMPOTENCY_CONFLICT',statusCode:409,safeMessage:'Workflow claim is no longer active.'});
                await tx.insert(workflowStepRuns).values({
                  workflowRunId:run.id,stepId:step.id,stepIndex:index,stepType:step.type,status:'awaiting_approval',
                  attempt:(priorStep?.attempt??0)+1,idempotencyKey,inputSnapshot:approval.preview,
                  approvalHash:approval.argumentsHash,approvalSummary:approval.summary,approvalExpiresAt:expiresAt,
                }).onConflictDoUpdate({target:[workflowStepRuns.workflowRunId,workflowStepRuns.stepId],set:{
                  status:'awaiting_approval',inputSnapshot:approval.preview,approvalHash:approval.argumentsHash,approvalSummary:approval.summary,approvalExpiresAt:expiresAt,finishedAt:null,errorMessage:null,
                }});
              });
              this.toolEngine.notices.notify(workflow.userId,{summary:approval.summary,page:'workflows',automation:workflow.name});
              return {runId:run.id,workflowId:workflow.id,status:'awaiting_approval',attempt:nextAttempt,stepOutputs};
            }
          }
          await refreshClaim();
          const result = await this.toolEngine.executeTool({
            userId: workflow.userId,
            toolName,
            expectedProvider: provider,
            rawArguments: {
              ...resolvedInput,
              _idempotencyKey: idempotencyKey,
            },
            source: 'workflow',
            workflowRunId: run.id,
            onWriteBoundary: () => { writeMayHaveExecuted = true; },
            workflowWriteAuthorized: step.allowAutomatedWrite === true || approvedWriteStarted,
            approvedHash,
          });

          await refreshClaim();
          const snapshot = { data: result.data };
          stepOutputs[step.id] = snapshot;

          await this.upsertStepRun({
            workflowRunId: run.id,
            stepId: step.id,
            stepIndex: index,
            stepType: step.type,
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
          // A refused approval means nothing was sent, so there is no outcome to verify.
          const refused = err instanceof AppError && err.code === 'APPROVAL_INVALID';
          const review = !refused && (approvedWriteStarted || writeMayHaveExecuted);
          const canRetry = !review && retryable && nextAttempt < maxAttempts;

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

          const finalStatus = review ? 'needs_review' : canRetry ? 'retrying' : 'failed';
          await this.db
            .update(workflowRuns)
            .set({
              status: finalStatus,
              finishedAt: finalStatus === 'retrying' ? null : new Date(),
              errorMessage: review ? 'Write outcome requires verification. Review provider effects before starting a new run.' : message,
            })
            .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'running'), eq(workflowRuns.attempt, nextAttempt)));

          if (finalStatus === 'needs_review' || finalStatus === 'failed') {
            this.toolEngine.notices.notifyAlert(workflow.userId, {
              kind: review ? 'interrupted' : 'failed',
              title: workflow.name,
              detail: review
                ? 'Write outcome requires verification before starting a new run.'
                : message,
              page: 'workflows',
            });
          }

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
    } finally {
      clearInterval(heartbeatTimer);
    }
  }

  async recoverFailedRun(params: {
    runId: string;
    workflowId: string;
    userId: string;
    mode: 'retry_failed_steps' | 'rerun_from_scratch';
    confirmRerunWithWrites?: boolean;
  }): Promise<{ run: WorkflowRunRow; resumed: boolean }> {
    return this.db.transaction(async (tx) => {
      const [run] = await tx
        .select()
        .from(workflowRuns)
        .where(and(
          eq(workflowRuns.id, params.runId),
          eq(workflowRuns.workflowId, params.workflowId),
          eq(workflowRuns.userId, params.userId)
        ))
        .for('update')
        .limit(1);

      if (!run) {
        throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Workflow run not found.' });
      }
      if (run.status !== 'failed') {
        throw new AppError({
          code: 'IDEMPOTENCY_CONFLICT',
          statusCode: 409,
          safeMessage: 'Only failed workflow runs can be recovered. Runs needing review must be reconciled manually.',
        });
      }

      const [workflow] = await tx
        .select()
        .from(workflows)
        .where(and(eq(workflows.id, run.workflowId), eq(workflows.userId, run.userId)))
        .limit(1);

      if (!workflow) {
        throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Parent workflow not found.' });
      }
      if (!workflow.enabled || workflow.paused) {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          safeMessage: 'Enable and unpause this workflow before recovering a run.',
        });
      }

      if (params.mode === 'retry_failed_steps') {
        if (!run.definitionHash || run.definitionHash !== definitionHash(workflow)) {
          throw new AppError({
            code: 'IDEMPOTENCY_CONFLICT',
            statusCode: 409,
            safeMessage: 'Workflow definition changed after this run; re-run from start instead.',
          });
        }

        const steps = await tx
          .select()
          .from(workflowStepRuns)
          .where(eq(workflowStepRuns.workflowRunId, run.id));

        const info = getRunRecoveryInfo(workflow, run, steps);
        if (!info.canRetryFailedSteps) {
          throw new AppError({
            code: 'IDEMPOTENCY_CONFLICT',
            statusCode: 409,
            safeMessage: info.reason ?? 'Failed steps cannot be retried safely.',
          });
        }

        const nextGeneration = Math.max(
          run.dispatchGeneration + 1,
          run.attempt - (workflow.retryPolicy?.maxAttempts ?? 3) + 1
        );

        const [updated] = await tx
          .update(workflowRuns)
          .set({
            status: 'queued',
            dispatchGeneration: nextGeneration,
            finishedAt: null,
            heartbeatAt: null,
            errorMessage: null,
          })
          .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'failed')))
          .returning();

        if (!updated) {
          throw new AppError({
            code: 'IDEMPOTENCY_CONFLICT',
            statusCode: 409,
            safeMessage: 'Run status changed before recovery could start.',
          });
        }
        return { run: updated, resumed: true };
      }

      const hasAutomatedWrites = (workflow.steps as WorkflowStep[]).some(
        (s) => (s.type === 'action' || s.type === 'http') && s.allowAutomatedWrite === true
      );
      if (hasAutomatedWrites && params.confirmRerunWithWrites !== true) {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          safeMessage: 'Re-running from start can repeat authorized write actions. Confirm before continuing.',
        });
      }

      const [created] = await tx
        .insert(workflowRuns)
        .values({
          workflowId: workflow.id,
          userId: workflow.userId,
          triggerSource: 'recovery',
          triggerEventId: null,
          triggerPayload: run.triggerPayload,
          definitionHash: definitionHash(workflow),
          status: 'queued',
          attempt: 0,
        })
        .returning();

      return { run: created!, resumed: false };
    });
  }

  private async upsertStepRun(params: {
    workflowRunId: string;
    stepId: string;
    stepIndex: number;
    stepType: WorkflowStep['type'];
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
