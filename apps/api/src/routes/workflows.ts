import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { workflows, workflowRuns, workflowStepRuns } from '@actionbridge/db';
import { AppError, HTTP_STEP_METHODS, HTTP_STEP_URL, PROVIDER_IDS, redactString, redactSecrets } from '@actionbridge/shared';
import {
  computeNextRunAt,
  evaluateConditions,
  resolveTemplateValue,
  resolveUrlTemplate,
  isValidCronExpression,
  MISSED_SCHEDULE_POLICIES,
  WORKFLOW_TEMPLATES,
} from '@actionbridge/workflows';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';
import { validateWebhookSource } from '../webhook-source.js';
import { hookSettings, publicWorkflow } from '../incoming-webhooks.js';

const conditionRuleSchema = z.object({
  path: z.string().min(1),
  operator: z.enum(['equals', 'not_equals', 'contains', 'gt', 'lt', 'exists']),
  value: z.unknown().optional(),
});

const workflowStepSchema = z.discriminatedUnion('type', [
  z.object({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(120),
    type: z.literal('action'),
    provider: z.enum(PROVIDER_IDS),
    toolName: z.string().min(1),
    allowAutomatedWrite: z.boolean().optional(),
    requireRunApproval: z.boolean().optional(),
    inputMapping: z.record(z.string(), z.unknown()).default({}),
  }),
  z.object({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(120),
    type: z.literal('http'),
    method: z.enum(HTTP_STEP_METHODS),
    url: z.string().max(2000).regex(HTTP_STEP_URL, 'Start the URL with https:// and a fixed host.'),
    body: z.unknown().optional(),
    useKey: z.boolean().optional(),
    allowAutomatedWrite: z.boolean().optional(),
    requireRunApproval: z.boolean().optional(),
  }),
  z.object({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(120),
    type: z.literal('transform'),
    outputTemplate: z.record(z.string(), z.unknown()),
  }),
  z.object({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(120),
    type: z.literal('condition'),
    rules: z.array(conditionRuleSchema).min(1),
    matchMode: z.enum(['all', 'any']).default('all'),
    onFalse: z.enum(['halt', 'skip_next']).default('halt'),
  }),
]);

const createWorkflowSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().max(1000).default(''),
  enabled: z.boolean().default(true),
  paused: z.boolean().default(false),
  triggerType: z.enum(['manual', 'schedule', 'webhook_github', 'webhook_slack', 'webhook_incoming']),
  triggerConfig: z.record(z.string(), z.unknown()).default({}),
  steps: z.array(workflowStepSchema).min(1).max(20),
  retryPolicy: z
    .object({
      maxAttempts: z.number().int().min(1).max(10).default(3),
      backoffMs: z.number().int().min(10).max(60_000).default(1000),
      backoffType: z.enum(['exponential', 'fixed']).default('exponential'),
    })
    .default({ maxAttempts: 3, backoffMs: 1000, backoffType: 'exponential' }),
});

// Zod defaults in a create schema can materialize absent PATCH keys.
 // Keep every absent field absent, so pausing a workflow cannot reset its configuration.
const updateWorkflowSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(1000).optional(),
  enabled: z.boolean().optional(),
  paused: z.boolean().optional(),
  triggerType: z.enum(['manual', 'schedule', 'webhook_github', 'webhook_slack', 'webhook_incoming']).optional(),
  triggerConfig: z.record(z.string(), z.unknown()).optional(),
  steps: z.array(workflowStepSchema).min(1).max(20).optional(),
  retryPolicy: z.object({
    maxAttempts: z.number().int().min(1).max(10),
    backoffMs: z.number().int().min(10).max(60_000),
    backoffType: z.enum(['exponential', 'fixed']),
  }).optional(),
});

function validateSteps(steps: z.infer<typeof workflowStepSchema>[], ctx: ApiContext, preview = false): void {
  const seen = new Set<string>();
  for (const step of steps) {
    if (!/^[A-Za-z0-9_-]+$/.test(step.id) || ['__proto__', 'constructor', 'prototype'].includes(step.id) || seen.has(step.id)) {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Workflow step IDs must be unique, safe identifiers.' });
    }
    seen.add(step.id);
    if (step.type === 'http') {
      const write = step.method !== 'GET';
      const modes = Number(step.allowAutomatedWrite === true) + Number(step.requireRunApproval === true);
      if (write ? modes > 1 || (!preview && modes === 0) : step.requireRunApproval === true) {
        throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'An HTTP step that sends data needs exactly one explicit mode: automated write or approval on every run.'});
      }
      if (JSON.stringify(step.body ?? null).length > 20_000) {
        throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'The HTTP body is too large.'});
      }
      continue;
    }
    if (step.type !== 'action') continue;
    const tool = ctx.registry.getTool(step.toolName);
    if (!tool || tool.provider !== step.provider) {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: `Unknown or mismatched provider tool in step "${step.id}".` });
    }
    if (!preview && Object.values(step.inputMapping).some(v => typeof v === 'string' && /^(?:C_GENERAL_REPLACE_ME|REPLACE_[A-Z_]+)$/.test(v))) {
      throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Replace the template destination ID before saving.'});
    }
    if (tool.actionType === 'destructive' || (step.requireRunApproval === true && (tool.actionType !== 'write' || step.allowAutomatedWrite === true)) ||
        (!preview && tool.actionType === 'write' && step.allowAutomatedWrite !== true && step.requireRunApproval !== true)) {
      throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Destructive tools are unavailable. Each write requires exactly one explicit mode: automated write or approval on every run.'});
    }
    if (Object.hasOwn(step.inputMapping, '_approvalId') || Object.hasOwn(step.inputMapping, '_idempotencyKey')) {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Workflow action mappings cannot set internal execution metadata.' });
    }
  }
}

function validateSchedule(config: Record<string, unknown>): Date {
  const cron = config.cron;
  if (typeof cron !== 'string' || !isValidCronExpression(cron)) {
    throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Schedule requires a valid numeric five-field UTC cron expression.'});
  }
  if (config.missedPolicy !== undefined && !MISSED_SCHEDULE_POLICIES.some(policy => policy === config.missedPolicy)) {
    throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Missed schedule policy must be skip, run_latest, or catch_up.'});
  }
  const next = computeNextRunAt(cron);
  if (!next) throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Cron expression has no supported future occurrence.'});
  return next;
}

export async function registerWorkflowRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);

  // Side-effect-free preview: stop at the first reachable provider action.
  // Never invoke a provider, fabricate its output, or persist an execution.
  app.post('/api/workflows/preview', { bodyLimit: 32768 }, async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const parsed = z.object({
      steps: z.array(workflowStepSchema).min(1).max(20),
      fixtures: z.record(z.string(),z.unknown()).default({}),
      payload: z.record(z.string(), z.unknown()).default({}),
    }).safeParse(request.body);
    if (!parsed.success) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Invalid preview steps or sample payload.' });
    validateSteps(parsed.data.steps, ctx, true);
    const outputs: Record<string, unknown> = Object.create(null);
    const results: Array<{ id: string; name: string; status: string; detail?: unknown }> = [];
    let stopped = false;
    let skipNext = false;
    const checkSize = (value: unknown) => {
      if (JSON.stringify(value).length > 65536) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Preview output exceeds the 64 KiB character budget.' });
    };
    for (const step of parsed.data.steps) {
      if (stopped || skipNext) {
        results.push({ id: step.id, name: step.name, status: stopped ? 'not_evaluated' : 'skipped' });
        skipNext = false;
        continue;
      }
      const context = { trigger: parsed.data.payload, steps: outputs };
      checkSize(context);
      if (step.type === 'condition') {
        const passed = evaluateConditions(step.rules, step.matchMode, context);
        outputs[step.id] = { passed };
        results.push({ id: step.id, name: step.name, status: passed ? 'condition_true' : 'condition_false', detail: { passed } });
        if (!passed) {
          if (step.onFalse === 'halt') stopped = true;
          else skipNext = true;
        }
        continue;
      }
      const template = step.type === 'action' ? step.inputMapping : step.type === 'http' ? { url: step.url, body: step.body } : step.outputTemplate;
      if ((JSON.stringify(template).match(/\{\{/g) ?? []).length > 100) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Preview supports at most 100 variable references per step.' });
      const mapped = resolveTemplateValue(template, context);
      checkSize(mapped);
      if (step.type === 'http') {
        if (step.method === 'GET' && Object.hasOwn(parsed.data.fixtures, step.id)) {
          const sample = parsed.data.fixtures[step.id];
          outputs[step.id] = { data: sample };
          checkSize(outputs);
          results.push({ id: step.id, name: step.name, status: 'sample_read', detail: redactSecrets(sample) });
          continue;
        }
        const request = { method: step.method, url: resolveUrlTemplate(step.url, context), ...(step.method !== 'GET' && step.body !== undefined ? { body: resolveTemplateValue(step.body, context) } : {}) };
        results.push({ id: step.id, name: step.name, status: 'action_not_executed', detail: redactSecrets(request) });
        stopped = true;
      } else if (step.type === 'action') {
        const tool = ctx.registry.getTool(step.toolName)!;
        const input = tool.inputSchema.safeParse(mapped);
        if (input.success && tool.actionType === 'read' && Object.hasOwn(parsed.data.fixtures, step.id)) {
          const sample = parsed.data.fixtures[step.id];
          outputs[step.id] = { data: sample };
          checkSize(outputs);
          results.push({ id: step.id, name: step.name, status: 'sample_read', detail: redactSecrets(sample) });
          continue;
        }
        results.push({ id: step.id, name: step.name, status: input.success ? 'action_not_executed' : 'invalid_action_input', detail: input.success ? redactSecrets(mapped) : { issues: input.error.issues.map((issue: z.ZodIssue) => ({ path: issue.path.join('.'), code: issue.code })) } });
        stopped = true;
      } else {
        outputs[step.id] = { data: mapped };
        checkSize(outputs);
        results.push({ id: step.id, name: step.name, status: 'transformed', detail: redactSecrets(mapped) });
      }
    }
    return reply.send({ mode: 'preview', providerCalls: 0, steps: results });
  });

  app.get('/api/workflows/templates', async (request, reply) => {
    await requireSession(request, ctx.db);
    return reply.send({ templates: WORKFLOW_TEMPLATES });
  });

  app.get('/api/workflows', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const rows = await ctx.db
      .select()
      .from(workflows)
      .where(eq(workflows.userId, auth.user.id))
      .orderBy(desc(workflows.updatedAt));
    return reply.send({ workflows: rows.map(publicWorkflow) });
  });

  app.post('/api/workflows', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    const parsed = createWorkflowSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: parsed.error.issues
          .map((i) => `${i.path.join('.') || 'workflow'}: ${i.message}`)
          .join('; '),
      });
    }

    validateSteps(parsed.data.steps, ctx);
    validateWebhookSource(parsed.data.triggerType,parsed.data.triggerConfig);

    let nextRunAt: Date | null = null;
    if (parsed.data.triggerType === 'schedule') {
      nextRunAt = validateSchedule(parsed.data.triggerConfig);
    }

    const [created] = await ctx.db
      .insert(workflows)
      .values({
        userId: auth.user.id,
        name: parsed.data.name,
        description: parsed.data.description,
        enabled: parsed.data.enabled,
        paused: parsed.data.paused,
        triggerType: parsed.data.triggerType,
        triggerConfig: hookSettings(parsed.data.triggerConfig),
        steps: parsed.data.steps,
        retryPolicy: parsed.data.retryPolicy,
        nextRunAt,
      })
      .returning();

    return reply.code(201).send({ workflow: publicWorkflow(created!) });
  });

  app.patch('/api/workflows/:id', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { id } = request.params as { id: string };

    const parsed = updateWorkflowSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const [existing] = await ctx.db
      .select()
      .from(workflows)
      .where(and(eq(workflows.id, id), eq(workflows.userId, auth.user.id)))
      .limit(1);

    if (!existing) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Workflow not found.',
      });
    }

    if (parsed.data.steps !== undefined) validateSteps(parsed.data.steps, ctx);

    const nextTriggerType = parsed.data.triggerType ?? existing.triggerType;
    const nextTriggerConfig = parsed.data.triggerConfig ?? existing.triggerConfig;
    if (parsed.data.triggerType !== undefined || parsed.data.triggerConfig !== undefined) validateWebhookSource(nextTriggerType,nextTriggerConfig);
    // Reset the cursor only on changes that authorize a new execution
    // definition or resume the schedule. Metadata-only patches must not
    // overwrite a cursor advanced concurrently by the worker.
    const resetSchedule = parsed.data.triggerType !== undefined || parsed.data.triggerConfig !== undefined ||
      parsed.data.steps !== undefined || parsed.data.retryPolicy !== undefined ||
      (parsed.data.paused === false && existing.paused) || (parsed.data.enabled === true && !existing.enabled);
    let nextRunAt: Date | null | undefined;
    if (nextTriggerType === 'schedule') {
      if (resetSchedule) nextRunAt = validateSchedule(nextTriggerConfig);
    } else if (resetSchedule) nextRunAt = null;

    const [updated] = await ctx.db
      .update(workflows)
      .set({
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
        ...(parsed.data.paused !== undefined ? { paused: parsed.data.paused } : {}),
        ...(parsed.data.triggerType !== undefined ? { triggerType: parsed.data.triggerType } : {}),
        // Changing the trigger type drops the old incoming address.
        ...(parsed.data.triggerConfig !== undefined || parsed.data.triggerType !== undefined
          ? { triggerConfig: hookSettings(nextTriggerConfig, nextTriggerType === 'webhook_incoming' ? existing : undefined) }
          : {}),
        ...(parsed.data.steps !== undefined ? { steps: parsed.data.steps } : {}),
        ...(parsed.data.retryPolicy !== undefined ? { retryPolicy: parsed.data.retryPolicy } : {}),
        ...(nextRunAt !== undefined ? { nextRunAt } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(workflows.id, id), eq(workflows.userId, auth.user.id)))
      .returning();

    return reply.send({ workflow: publicWorkflow(updated!) });
  });

  app.delete('/api/workflows/:id', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { id } = request.params as { id: string };

    const deleted = await ctx.db
      .delete(workflows)
      .where(and(eq(workflows.id, id), eq(workflows.userId, auth.user.id)))
      .returning({ id: workflows.id });

    if (deleted.length === 0) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Workflow not found.',
      });
    }

    return reply.send({ ok: true, deletedId: id });
  });

  app.post('/api/workflows/:id/run', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { id } = request.params as { id: string };

    const [workflow] = await ctx.db
      .select()
      .from(workflows)
      .where(and(eq(workflows.id, id), eq(workflows.userId, auth.user.id)))
      .limit(1);

    if (!workflow) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Workflow not found.',
      });
    }

    if (!workflow.enabled || workflow.paused) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Enable and unpause this workflow before running it.',
      });
    }

    const body = z.object({ payload: z.record(z.string(), z.unknown()).optional() }).safeParse(request.body ?? {});
    if (!body.success) {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Workflow trigger payload must be a JSON object.' });
    }
    const { run } = await ctx.workflowEngine.enqueueRun({
      workflow,
      triggerSource: 'manual',
      triggerPayload: body.data.payload ?? {},
    });

    await ctx.dispatchWorkflowRun({
      runId: run.id,
      workflowId: workflow.id,
      userId: workflow.userId,
      maxAttempts: workflow.retryPolicy?.maxAttempts,
      backoffMs: workflow.retryPolicy?.backoffMs,
    });

    const [latestRun] = await ctx.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.id, run.id))
      .limit(1);

    const stepRuns = await ctx.db
      .select()
      .from(workflowStepRuns)
      .where(eq(workflowStepRuns.workflowRunId, run.id));


    return reply.send({
      run: latestRun ?? run,
      steps: stepRuns.map(({approvalHash,...visible})=>visible),
    });
  });

  app.post('/api/workflows/:id/runs/:runId/approval', async (request,reply)=>{
    const auth = await requireSession(request,ctx.db);
    verifyCsrfRequest(request,auth.session,allowedOrigins);
    const params=z.object({id:z.uuid(),runId:z.uuid()}).safeParse(request.params);
    const body=z.object({stepId:z.string().min(1).max(64),decision:z.enum(['approve','deny'])}).strict().safeParse(request.body);
    if (!params.success || !body.success) throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid workflow approval decision.'});
    const run = await ctx.workflowEngine.decideRunApproval({
      runId:params.data.runId,workflowId:params.data.id,userId:auth.user.id,stepId:body.data.stepId,decision:body.data.decision,
    });
    if (run.status === 'queued') {
      const [wf]=await ctx.db.select({retryPolicy:workflows.retryPolicy}).from(workflows).where(and(eq(workflows.id,run.workflowId),eq(workflows.userId,auth.user.id))).limit(1);
      await ctx.dispatchWorkflowRun({runId:run.id,workflowId:run.workflowId,userId:auth.user.id,dispatchGeneration:run.dispatchGeneration,
        maxAttempts:Math.max(1,(wf?.retryPolicy.maxAttempts??3)+run.dispatchGeneration-run.attempt),backoffMs:wf?.retryPolicy.backoffMs});
    }
    const [latest]=await ctx.db.select().from(workflowRuns).where(and(eq(workflowRuns.id,run.id),eq(workflowRuns.userId,auth.user.id))).limit(1);
    return reply.header('Cache-Control','no-store').send({run:latest??run});
  });

  app.post('/api/workflows/:id/runs/:runId/reconcile', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const params = z.object({ id: z.uuid(), runId: z.uuid() }).safeParse(request.params);
    const body = z.object({ note: z.string().trim().min(10).max(2000), confirmReviewed: z.literal(true) }).safeParse(request.body);
    if (!params.success || !body.success) {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Confirm that external effects were reviewed and provide a reconciliation note (10–2000 characters).' });
    }
    const { id, runId } = params.data;
    const filter = and(eq(workflowRuns.id, runId), eq(workflowRuns.workflowId, id), eq(workflowRuns.userId, auth.user.id));
    const [existing] = await ctx.db.select({ status: workflowRuns.status }).from(workflowRuns).where(filter).limit(1);
    if (!existing) throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Workflow run not found.' });
    const [updated] = await ctx.db.update(workflowRuns).set({
      status: 'reconciled', reconciledAt: new Date(), reconciliationNote: redactString(body.data.note),
    }).where(and(filter, eq(workflowRuns.status, 'needs_review'))).returning();
    if (!updated) throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409, safeMessage: 'Only runs requiring review can be reconciled.' });
    return reply.send({ run: updated });
  });

  app.get('/api/workflows/:id/runs', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const { id } = request.params as { id: string };

    const cursor = z.object({ before:z.string().uuid().optional(), run:z.string().uuid().optional() }).safeParse(request.query);
    if (!cursor.success) throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid history cursor.'});
    const owner = and(eq(workflowRuns.workflowId,id),eq(workflowRuns.userId,auth.user.id));
    const before = cursor.data.before;
    const rows = await ctx.db
      .select()
      .from(workflowRuns)
      .where(and(owner, cursor.data.run ? eq(workflowRuns.id,cursor.data.run) : undefined, before ? sql`(${workflowRuns.createdAt}, ${workflowRuns.id}) < (
        select created_at, id from workflow_runs where id = ${before} and workflow_id = ${id} and user_id = ${auth.user.id}
      )` : undefined))
      .orderBy(desc(workflowRuns.createdAt),desc(workflowRuns.id))
      .limit(31);
    const runs = rows.slice(0,30);

    const enriched = await Promise.all(
      runs.map(async (run) => {
        const steps = await ctx.db
          .select()
          .from(workflowStepRuns)
          .where(eq(workflowStepRuns.workflowRunId, run.id));
        return {
          ...run,
          steps: steps.sort((a, b) => a.stepIndex - b.stepIndex).map(({approvalHash,...visible})=>visible),
        };
      })
    );

    return reply.send({ runs: enriched, next: rows.length > 30 ? runs.at(-1)?.id : null });
  });
}
