import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { providerConnections, workflows, workflowRuns, workflowStepRuns } from '@actionbridge/db';
import { hasRequiredScopes } from '@actionbridge/providers';
import {
  AppError,
  HTTP_STEP_METHODS,
  HTTP_STEP_URL,
  PROVIDER_IDS,
  hashArguments,
  redactString,
  redactSecrets,
  type ProviderId,
  type WorkflowRetryPolicy,
  type WorkflowStep,
  type WorkflowTriggerType,
} from '@actionbridge/shared';
import {
  computeNextRunAt,
  evaluateConditions,
  getRunRecoveryInfo,
  getWorkflowDefinitionHash,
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
    deduplicateBy: z.string().max(200).regex(/^steps\.[A-Za-z0-9_-]+\.data(?:\.[A-Za-z0-9_-]+|\[\d+\])+$/).optional(),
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

const MAX_WORKFLOW_VERSIONS = 15;

export interface WorkflowVersionSnapshot {
  version: number;
  savedAt: string;
  summary: string;
  name: string;
  description: string;
  triggerType: WorkflowTriggerType;
  triggerConfig: Record<string, unknown>;
  steps: WorkflowStep[];
  retryPolicy: WorkflowRetryPolicy;
  stepCount: number;
  definitionHash: string;
}

export interface WorkflowValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  stepId?: string;
  stepIndex?: number;
  field?: string;
}

function stripInternalTriggerFields(config: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const { hookHash: _hash, hookCreatedAt: _created, _versions: _versions, ...publicConfig } = config ?? {};
  return publicConfig;
}

function sanitizeStepsForSafeReuse(steps: WorkflowStep[]): WorkflowStep[] {
  return steps.map((step) => {
    if ((step.type === 'action' || step.type === 'http') && step.allowAutomatedWrite === true) {
      return { ...step, allowAutomatedWrite: false, requireRunApproval: true };
    }
    return step;
  });
}

function extractVersions(row: typeof workflows.$inferSelect): WorkflowVersionSnapshot[] {
  const raw = row.triggerConfig?._versions;
  if (!Array.isArray(raw) || raw.length === 0) {
    return [
      {
        version: 1,
        savedAt: (row.updatedAt ?? row.createdAt ?? new Date()).toISOString(),
        summary: 'Current saved version',
        name: row.name,
        description: row.description,
        triggerType: row.triggerType,
        triggerConfig: stripInternalTriggerFields(row.triggerConfig),
        steps: row.steps,
        retryPolicy: row.retryPolicy,
        stepCount: row.steps.length,
        definitionHash: getWorkflowDefinitionHash(row),
      },
    ];
  }
  return raw
    .filter((entry): entry is WorkflowVersionSnapshot => Boolean(entry && typeof entry === 'object' && typeof (entry as WorkflowVersionSnapshot).version === 'number'))
    .map((entry) => ({
      ...entry,
      triggerConfig: stripInternalTriggerFields(entry.triggerConfig),
    }))
    .sort((a, b) => b.version - a.version);
}

function appendWorkflowVersion(
  existingTriggerConfig: Record<string, unknown> | null | undefined,
  nextTriggerConfig: Record<string, unknown>,
  snapshotInput: {
    name: string;
    description: string;
    triggerType: WorkflowTriggerType;
    steps: WorkflowStep[];
    retryPolicy: WorkflowRetryPolicy;
    summary: string;
  }
): { storedTriggerConfig: Record<string, unknown>; version: number } {
  const prevRaw = Array.isArray(existingTriggerConfig?._versions)
    ? (existingTriggerConfig._versions as WorkflowVersionSnapshot[])
    : [];
  const nextVersion = prevRaw.reduce((max, item) => Math.max(max, Number(item?.version ?? 0)), 0) + 1;
  const publicConfig = stripInternalTriggerFields(nextTriggerConfig);
  const definitionHash = hashArguments({
    steps: snapshotInput.steps,
    triggerType: snapshotInput.triggerType,
    triggerConfig: publicConfig,
    retryPolicy: snapshotInput.retryPolicy,
  });
  const snapshot: WorkflowVersionSnapshot = {
    version: nextVersion,
    savedAt: new Date().toISOString(),
    summary: snapshotInput.summary,
    name: snapshotInput.name,
    description: snapshotInput.description,
    triggerType: snapshotInput.triggerType,
    triggerConfig: publicConfig,
    steps: snapshotInput.steps,
    retryPolicy: snapshotInput.retryPolicy,
    stepCount: snapshotInput.steps.length,
    definitionHash,
  };
  const nextVersions = [...prevRaw, snapshot].slice(-MAX_WORKFLOW_VERSIONS);
  return {
    storedTriggerConfig: { ...nextTriggerConfig, _versions: nextVersions },
    version: nextVersion,
  };
}

function extractStepReferences(step: Record<string, unknown>): string[] {
  const raw = JSON.stringify(
    step.type === 'http'
      ? [step.url, step.body]
      : step.type === 'action'
        ? step.inputMapping
        : step.type === 'transform'
          ? step.outputTemplate
          : {}
  );
  const refs = new Set<string>();
  for (const match of raw.matchAll(/\{\{\s*steps\.([A-Za-z0-9_-]+)(?=\.|\[|\s*\}\})/g)) {
    if (match[1]) refs.add(match[1]);
  }
  if (Array.isArray(step.rules)) {
    for (const rule of step.rules) {
      if (rule && typeof rule === 'object' && typeof (rule as Record<string, unknown>).path === 'string') {
        const match = /^steps\.([A-Za-z0-9_-]+)(?=\.|\[|$)/.exec(
          String((rule as Record<string, unknown>).path)
        );
        if (match?.[1]) refs.add(match[1]);
      }
    }
  }
  return Array.from(refs);
}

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
    if (step.deduplicateBy !== undefined) {
      const source = step.deduplicateBy.split('.')[1]!;
      if (tool.actionType !== 'write' || source === step.id || !seen.has(source)) {
        throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400,
          safeMessage: 'Duplicate protection requires a write and a source ID from an earlier step.' });
      }
    }
    if (!preview && Object.values(step.inputMapping).some(v => typeof v === 'string' && /^(?:C_GENERAL_REPLACE_ME|REPLACE_[A-Z_]+|srv-REPLACE_ME|@replace_chat_id)$/i.test(v.trim()))) {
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

  // Side-effect-free validation: inspect structure, step references, write policies, and provider readiness.
  app.post('/api/workflows/validate', { bodyLimit: 32768 }, async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    const parsedBody = z
      .object({
        name: z.string().max(160).optional(),
        triggerType: z.enum(['manual', 'schedule', 'webhook_github', 'webhook_slack', 'webhook_incoming']),
        triggerConfig: z.record(z.string(), z.unknown()).default({}),
        steps: z.array(z.unknown()),
      })
      .safeParse(request.body);

    if (!parsedBody.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Provide a valid workflow payload to validate.',
      });
    }

    const errors: WorkflowValidationIssue[] = [];
    const warnings: WorkflowValidationIssue[] = [];

    if (!parsedBody.data.name || !parsedBody.data.name.trim()) {
      errors.push({
        severity: 'error',
        code: 'MISSING_NAME',
        field: 'name',
        message: 'Enter an automation name before saving.',
      });
    }

    if (parsedBody.data.steps.length === 0) {
      errors.push({
        severity: 'error',
        code: 'EMPTY_STEPS',
        field: 'steps',
        message: 'Add at least one step to the workflow.',
      });
    } else if (parsedBody.data.steps.length > 20) {
      errors.push({
        severity: 'error',
        code: 'TOO_MANY_STEPS',
        field: 'steps',
        message: 'Workflows support at most 20 steps.',
      });
    }

    if (parsedBody.data.triggerType === 'schedule') {
      try {
        validateSchedule(parsedBody.data.triggerConfig);
      } catch (err) {
        errors.push({
          severity: 'error',
          code: 'INVALID_SCHEDULE',
          field: 'triggerConfig',
          message: err instanceof AppError ? err.safeMessage : 'Invalid schedule configuration.',
        });
      }
    } else {
      try {
        validateWebhookSource(parsedBody.data.triggerType, parsedBody.data.triggerConfig);
      } catch (err) {
        errors.push({
          severity: 'error',
          code: 'INVALID_TRIGGER_SOURCE',
          field: 'triggerConfig',
          message: err instanceof AppError ? err.safeMessage : 'Invalid webhook source filter.',
        });
      }
    }

    const connections = await ctx.db
      .select({
        provider: providerConnections.provider,
        status: providerConnections.status,
        scopes: providerConnections.scopes,
      })
      .from(providerConnections)
      .where(eq(providerConnections.userId, auth.user.id));

    const connectionByProvider = new Map(connections.map((c) => [c.provider, c]));
    const catalogByTool = new Map(ctx.registry.listCatalog().map((item) => [item.name, item]));

    const seenIds = new Set<string>();
    const availableStepIds = new Set<string>();

    for (let index = 0; index < parsedBody.data.steps.length; index++) {
      const rawStep = parsedBody.data.steps[index];
      const stepObj =
        rawStep && typeof rawStep === 'object' && !Array.isArray(rawStep)
          ? (rawStep as Record<string, unknown>)
          : null;
      const stepId = typeof stepObj?.id === 'string' ? stepObj.id : '';

      const stepCheck = workflowStepSchema.safeParse(rawStep);
      if (!stepCheck.success) {
        errors.push({
          severity: 'error',
          code: 'INVALID_STEP_SCHEMA',
          stepId: stepId || undefined,
          stepIndex: index,
          message: `Step ${index + 1}: ${stepCheck.error.issues[0]?.message ?? 'Invalid step configuration.'}`,
        });
        if (stepId) availableStepIds.add(stepId);
        continue;
      }

      const step = stepCheck.data;
      if (!/^[A-Za-z0-9_-]+$/.test(step.id) || ['__proto__', 'constructor', 'prototype'].includes(step.id)) {
        errors.push({
          severity: 'error',
          code: 'INVALID_STEP_ID',
          stepId: step.id,
          stepIndex: index,
          field: 'id',
          message: `Step ${index + 1} has an invalid step ID "${step.id}".`,
        });
      } else if (seenIds.has(step.id)) {
        errors.push({
          severity: 'error',
          code: 'DUPLICATE_STEP_ID',
          stepId: step.id,
          stepIndex: index,
          field: 'id',
          message: `Step ${index + 1} reuses step ID "${step.id}". Step IDs must be unique.`,
        });
      }
      seenIds.add(step.id);

      for (const refId of extractStepReferences(step as unknown as Record<string, unknown>)) {
        if (!availableStepIds.has(refId)) {
          errors.push({
            severity: 'error',
            code: 'FORWARD_OR_UNKNOWN_REF',
            stepId: step.id,
            stepIndex: index,
            message: `Step ${index + 1} ("${step.name}") references "{{steps.${refId}}}" before it runs.`,
          });
        }
      }

      if (step.type === 'http') {
        const isWrite = step.method !== 'GET';
        const modes = Number(step.allowAutomatedWrite === true) + Number(step.requireRunApproval === true);
        if (isWrite ? modes !== 1 : step.requireRunApproval === true) {
          errors.push({
            severity: 'error',
            code: 'WRITE_MODE_REQUIRED',
            stepId: step.id,
            stepIndex: index,
            message: `HTTP step ${index + 1} ("${step.name}") requires an explicit write authorization mode.`,
          });
        }
        if (JSON.stringify(step.body ?? null).length > 20_000) {
          errors.push({
            severity: 'error',
            code: 'HTTP_BODY_TOO_LARGE',
            stepId: step.id,
            stepIndex: index,
            message: `HTTP step ${index + 1} ("${step.name}") exceeds the 20 KB body limit.`,
          });
        }
      } else if (step.type === 'action') {
        const tool = ctx.registry.getTool(step.toolName);
        if (!tool || tool.provider !== step.provider) {
          errors.push({
            severity: 'error',
            code: 'UNKNOWN_TOOL',
            stepId: step.id,
            stepIndex: index,
            message: `Step ${index + 1} ("${step.name}") references an unknown or mismatched provider tool.`,
          });
        } else {
          if (tool.actionType === 'destructive') {
            errors.push({
              severity: 'error',
              code: 'DESTRUCTIVE_FORBIDDEN',
              stepId: step.id,
              stepIndex: index,
              message: `Step ${index + 1} ("${step.name}") uses a destructive action, which cannot run in automations.`,
            });
          } else if (
            (step.requireRunApproval === true && (tool.actionType !== 'write' || step.allowAutomatedWrite === true)) ||
            (tool.actionType === 'write' && step.allowAutomatedWrite !== true && step.requireRunApproval !== true)
          ) {
            errors.push({
              severity: 'error',
              code: 'WRITE_MODE_REQUIRED',
              stepId: step.id,
              stepIndex: index,
              message: `Write step ${index + 1} ("${step.name}") needs an explicit write mode: Ask on each run or Automatic.`,
            });
          }

          if (Object.hasOwn(step.inputMapping, '_approvalId') || Object.hasOwn(step.inputMapping, '_idempotencyKey')) {
            errors.push({
              severity: 'error',
              code: 'RESERVED_METADATA',
              stepId: step.id,
              stepIndex: index,
              message: `Step ${index + 1} ("${step.name}") cannot set internal execution metadata.`,
            });
          }

          if (Object.values(step.inputMapping).some((v) => typeof v === 'string' && /^(?:C_GENERAL_REPLACE_ME|REPLACE_[A-Z_]+|srv-REPLACE_ME|@replace_chat_id)$/i.test(v.trim()))) {
            errors.push({
              severity: 'error',
              code: 'PLACEHOLDER_DESTINATION',
              stepId: step.id,
              stepIndex: index,
              message: `Step ${index + 1} ("${step.name}") still contains a placeholder template destination ID.`,
            });
          }

          const catalogItem = catalogByTool.get(tool.name);
          const requiredFields = Array.isArray((catalogItem?.inputJsonSchema as { required?: unknown })?.required)
            ? ((catalogItem?.inputJsonSchema as { required: string[] }).required)
            : [];
          for (const reqField of requiredFields) {
            const val = step.inputMapping[reqField];
            if (val === undefined || val === null || val === '') {
              errors.push({
                severity: 'error',
                code: 'MISSING_REQUIRED_INPUT',
                stepId: step.id,
                stepIndex: index,
                field: reqField,
                message: `Step ${index + 1} ("${step.name}") is missing required input "${reqField}".`,
              });
            }
          }

          const conn = connectionByProvider.get(step.provider);
          if (!conn || conn.status !== 'connected') {
            warnings.push({
              severity: 'warning',
              code: 'PROVIDER_DISCONNECTED',
              stepId: step.id,
              stepIndex: index,
              message: `Connect ${step.provider} in Apps before running step ${index + 1} ("${step.name}").`,
            });
          } else {
            const scopeCheck = hasRequiredScopes(tool, conn.scopes ?? []);
            if (!scopeCheck.ok) {
              warnings.push({
                severity: 'warning',
                code: 'MISSING_SCOPES',
                stepId: step.id,
                stepIndex: index,
                message: `Step ${index + 1} ("${step.name}") needs additional ${step.provider} permissions: ${scopeCheck.missingScopes.join(', ')}.`,
              });
            }
          }
        }
      }

      availableStepIds.add(step.id);
    }

    return reply.send({
      valid: errors.length === 0,
      errors,
      warnings,
    });
  });

  // Side-effect-free preview: stop at the first reachable provider action (or right after targetStepId).
  // Never invoke a provider, fabricate its output, or persist an execution.
  app.post('/api/workflows/preview', { bodyLimit: 32768 }, async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const parsed = z.object({
      steps: z.array(workflowStepSchema).min(1).max(20),
      fixtures: z.record(z.string(),z.unknown()).default({}),
      payload: z.record(z.string(), z.unknown()).default({}),
      targetStepId: z.string().min(1).max(64).optional(),
    }).safeParse(request.body);
    if (!parsed.success) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Invalid preview steps or sample payload.' });
    validateSteps(parsed.data.steps, ctx, true);
    const targetStepId = parsed.data.targetStepId;
    const targetStep = targetStepId ? parsed.data.steps.find((s) => s.id === targetStepId) : undefined;
    if (targetStepId && !targetStep) {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: `Target step "${targetStepId}" was not found in workflow steps.` });
    }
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
        if (targetStepId && step.id === targetStepId) {
          stopped = true;
          break;
        }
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
      } else {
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
          } else {
            const httpRequest = { method: step.method, url: resolveUrlTemplate(step.url, context), ...(step.method !== 'GET' && step.body !== undefined ? { body: resolveTemplateValue(step.body, context) } : {}) };
            results.push({ id: step.id, name: step.name, status: 'action_not_executed', detail: redactSecrets(httpRequest) });
            stopped = true;
          }
        } else if (step.type === 'action') {
          const tool = ctx.registry.getTool(step.toolName)!;
          const input = tool.inputSchema.safeParse(mapped);
          if (input.success && tool.actionType === 'read' && Object.hasOwn(parsed.data.fixtures, step.id)) {
            const sample = parsed.data.fixtures[step.id];
            outputs[step.id] = { data: sample };
            checkSize(outputs);
            results.push({ id: step.id, name: step.name, status: 'sample_read', detail: redactSecrets(sample) });
          } else {
            results.push({ id: step.id, name: step.name, status: input.success ? 'action_not_executed' : 'invalid_action_input', detail: input.success ? redactSecrets(mapped) : { issues: input.error.issues.map((issue: z.ZodIssue) => ({ path: issue.path.join('.'), code: issue.code })) } });
            stopped = true;
          }
        } else {
          outputs[step.id] = { data: mapped };
          checkSize(outputs);
          results.push({ id: step.id, name: step.name, status: 'transformed', detail: redactSecrets(mapped) });
        }
      }
      if (targetStepId && step.id === targetStepId) break;
    }
    if (targetStepId && targetStep) {
      const matched = results.find((entry) => entry.id === targetStepId);
      const targetResult =
        matched && matched.status !== 'not_evaluated'
          ? matched
          : {
              id: targetStepId,
              name: targetStep.name,
              status: matched?.status === 'skipped' ? 'skipped' : 'not_reached',
              detail: {
                reason:
                  matched?.status === 'skipped'
                    ? 'Skipped by an earlier condition step.'
                    : 'Stopped at an earlier step or condition. Provide sample fixtures for earlier read steps to test this step directly.',
              },
            };
      return reply.send({ mode: 'step_preview', targetStepId, providerCalls: 0, steps: results, targetResult });
    }
    return reply.send({ mode: 'preview', providerCalls: 0, steps: results });
  });

  app.get('/api/workflows/templates', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const conns = await ctx.db
      .select({
        provider: providerConnections.provider,
        status: providerConnections.status,
        scopes: providerConnections.scopes,
      })
      .from(providerConnections)
      .where(eq(providerConnections.userId, auth.user.id));

    const connByProvider = new Map(conns.map((c) => [c.provider, c]));

    const templates = WORKFLOW_TEMPLATES.map((tpl) => {
      const providerSet = new Set<ProviderId>();
      if (tpl.triggerType === 'webhook_github') providerSet.add('github');
      if (tpl.triggerType === 'webhook_slack') providerSet.add('slack');

      const missingByProvider = new Map<string, Set<string>>();
      const permissionMap = new Map<
        string,
        { provider: string; displayName: string; scope: string; granted: boolean }
      >();
      let writeStepsCount = 0;

      for (const step of tpl.steps) {
        if (step.type !== 'action') continue;
        providerSet.add(step.provider);
        const tool = ctx.registry.getTool(step.toolName);
        if (!tool) continue;
        if (tool.actionType !== 'read') writeStepsCount += 1;

        const conn = connByProvider.get(step.provider);
        const isConnected = conn?.status === 'connected';
        const grantedScopes = conn?.scopes ?? [];
        const scopeCheck = isConnected
          ? hasRequiredScopes(tool, grantedScopes)
          : { ok: false, missingScopes: tool.requiredScopes };

        if (!scopeCheck.ok && scopeCheck.missingScopes.length > 0) {
          const set = missingByProvider.get(step.provider) ?? new Set<string>();
          for (const missing of scopeCheck.missingScopes) set.add(missing);
          missingByProvider.set(step.provider, set);
        }

        const displayName = ctx.registry.getProvider(step.provider)?.displayName ?? step.provider;
        for (const scope of tool.requiredScopes) {
          const key = `${step.provider}:${scope}`;
          const prev = permissionMap.get(key);
          const granted = isConnected && grantedScopes.includes(scope);
          permissionMap.set(key, {
            provider: step.provider,
            displayName,
            scope,
            granted: prev ? prev.granted && granted : granted,
          });
        }
      }

      const requiredConnections = Array.from(providerSet).map((provider) => {
        const conn = connByProvider.get(provider);
        const displayName = ctx.registry.getProvider(provider)?.displayName ?? provider;
        const connected = conn?.status === 'connected';
        return {
          provider,
          displayName,
          connected,
          status: conn?.status ?? 'disconnected',
          missingScopes: Array.from(missingByProvider.get(provider) ?? []),
        };
      });

      const requiredPermissions = Array.from(permissionMap.values());
      const readyToActivate = requiredConnections.every(
        (c) => c.connected && c.missingScopes.length === 0
      );

      return {
        ...tpl,
        requiredConnections,
        requiredPermissions,
        writeStepsCount,
        readyToActivate,
      };
    });

    return reply.header('Cache-Control', 'private, no-store').send({ templates });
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

    const baseTriggerConfig = hookSettings(parsed.data.triggerConfig);
    const { storedTriggerConfig } = appendWorkflowVersion(undefined, baseTriggerConfig, {
      name: parsed.data.name,
      description: parsed.data.description,
      triggerType: parsed.data.triggerType,
      steps: parsed.data.steps,
      retryPolicy: parsed.data.retryPolicy,
      summary: `Initial version (${parsed.data.steps.length} step${parsed.data.steps.length === 1 ? '' : 's'})`,
    });

    const [created] = await ctx.db
      .insert(workflows)
      .values({
        userId: auth.user.id,
        name: parsed.data.name,
        description: parsed.data.description,
        enabled: parsed.data.enabled,
        paused: parsed.data.paused,
        triggerType: parsed.data.triggerType,
        triggerConfig: storedTriggerConfig,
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

    const nextName = parsed.data.name ?? existing.name;
    const nextDescription = parsed.data.description ?? existing.description;
    const nextTriggerType = parsed.data.triggerType ?? existing.triggerType;
    const nextTriggerConfig = parsed.data.triggerConfig ?? existing.triggerConfig;
    const nextSteps = (parsed.data.steps ?? existing.steps) as WorkflowStep[];
    const nextRetryPolicy = parsed.data.retryPolicy ?? existing.retryPolicy;

    if (parsed.data.triggerType !== undefined || parsed.data.triggerConfig !== undefined) {
      validateWebhookSource(nextTriggerType, nextTriggerConfig);
    }

    const definitionChanged =
      parsed.data.name !== undefined ||
      parsed.data.description !== undefined ||
      parsed.data.triggerType !== undefined ||
      parsed.data.triggerConfig !== undefined ||
      parsed.data.steps !== undefined ||
      parsed.data.retryPolicy !== undefined;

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

    let storedTriggerConfig: Record<string, unknown> | undefined;
    if (definitionChanged) {
      const sanitizedBase = hookSettings(
        nextTriggerConfig,
        nextTriggerType === 'webhook_incoming' ? existing : undefined
      );
      storedTriggerConfig = appendWorkflowVersion(existing.triggerConfig, sanitizedBase, {
        name: nextName,
        description: nextDescription,
        triggerType: nextTriggerType,
        steps: nextSteps,
        retryPolicy: nextRetryPolicy,
        summary: `Updated (${nextSteps.length} step${nextSteps.length === 1 ? '' : 's'}, ${nextTriggerType})`,
      }).storedTriggerConfig;
    }

    const [updated] = await ctx.db
      .update(workflows)
      .set({
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
        ...(parsed.data.paused !== undefined ? { paused: parsed.data.paused } : {}),
        ...(parsed.data.triggerType !== undefined ? { triggerType: parsed.data.triggerType } : {}),
        ...(storedTriggerConfig !== undefined ? { triggerConfig: storedTriggerConfig } : {}),
        ...(parsed.data.steps !== undefined ? { steps: parsed.data.steps } : {}),
        ...(parsed.data.retryPolicy !== undefined ? { retryPolicy: parsed.data.retryPolicy } : {}),
        ...(nextRunAt !== undefined ? { nextRunAt } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(workflows.id, id), eq(workflows.userId, auth.user.id)))
      .returning();

    return reply.send({ workflow: publicWorkflow(updated!) });
  });

  app.get('/api/workflows/:id/versions', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const params = z.object({ id: z.uuid() }).safeParse(request.params);
    if (!params.success) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Workflow not found.' });
    }

    const [existing] = await ctx.db
      .select()
      .from(workflows)
      .where(and(eq(workflows.id, params.data.id), eq(workflows.userId, auth.user.id)))
      .limit(1);

    if (!existing) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Workflow not found.' });
    }

    const versions = extractVersions(existing);
    return reply.send({
      workflowId: existing.id,
      currentVersion: versions[0]?.version ?? 1,
      versions,
    });
  });

  app.post('/api/workflows/:id/versions/:version/restore', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const params = z
      .object({ id: z.uuid(), version: z.coerce.number().int().min(1).max(100_000) })
      .safeParse(request.params);
    if (!params.success) {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Invalid workflow version identifier.' });
    }

    const [existing] = await ctx.db
      .select()
      .from(workflows)
      .where(and(eq(workflows.id, params.data.id), eq(workflows.userId, auth.user.id)))
      .limit(1);

    if (!existing) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Workflow not found.' });
    }

    const versions = extractVersions(existing);
    const target = versions.find((v) => v.version === params.data.version);
    if (!target) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Workflow version not found.' });
    }

    const safeSteps = sanitizeStepsForSafeReuse(target.steps);
    validateSteps(safeSteps as z.infer<typeof workflowStepSchema>[], ctx);
    validateWebhookSource(target.triggerType, target.triggerConfig);
    const nextRunAt = target.triggerType === 'schedule' ? validateSchedule(target.triggerConfig) : null;

    const sanitizedBase = hookSettings(
      target.triggerConfig,
      target.triggerType === 'webhook_incoming' ? existing : undefined
    );
    const { storedTriggerConfig, version: currentVersion } = appendWorkflowVersion(
      existing.triggerConfig,
      sanitizedBase,
      {
        name: target.name,
        description: target.description,
        triggerType: target.triggerType,
        steps: safeSteps,
        retryPolicy: target.retryPolicy,
        summary: `Restored from v${params.data.version}`,
      }
    );

    const [updated] = await ctx.db
      .update(workflows)
      .set({
        name: target.name,
        description: target.description,
        triggerType: target.triggerType,
        triggerConfig: storedTriggerConfig,
        steps: safeSteps,
        retryPolicy: target.retryPolicy,
        nextRunAt,
        updatedAt: new Date(),
      })
      .where(and(eq(workflows.id, existing.id), eq(workflows.userId, auth.user.id)))
      .returning();

    return reply.send({
      workflow: publicWorkflow(updated!),
      restoredFromVersion: params.data.version,
      currentVersion,
    });
  });

  app.post('/api/workflows/:id/duplicate', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const params = z.object({ id: z.uuid() }).safeParse(request.params);
    if (!params.success) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Workflow not found.' });
    }
    const body = z
      .object({ name: z.string().trim().min(1).max(160).optional() })
      .safeParse(request.body ?? {});
    if (!body.success) {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Invalid duplicate workflow name.' });
    }

    const [existing] = await ctx.db
      .select()
      .from(workflows)
      .where(and(eq(workflows.id, params.data.id), eq(workflows.userId, auth.user.id)))
      .limit(1);

    if (!existing) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Workflow not found.' });
    }

    const duplicateName = (body.data.name ?? `Copy of ${existing.name}`).slice(0, 160);
    const safeSteps = sanitizeStepsForSafeReuse(existing.steps);
    const cleanTriggerConfig = stripInternalTriggerFields(existing.triggerConfig);
    const nextRunAt = existing.triggerType === 'schedule' ? validateSchedule(cleanTriggerConfig) : null;

    const { storedTriggerConfig } = appendWorkflowVersion(undefined, cleanTriggerConfig, {
      name: duplicateName,
      description: existing.description,
      triggerType: existing.triggerType,
      steps: safeSteps,
      retryPolicy: existing.retryPolicy,
      summary: `Duplicated from "${existing.name.slice(0, 60)}"`,
    });

    const [created] = await ctx.db
      .insert(workflows)
      .values({
        userId: auth.user.id,
        name: duplicateName,
        description: existing.description,
        enabled: true,
        paused: true,
        triggerType: existing.triggerType,
        triggerConfig: storedTriggerConfig,
        steps: safeSteps,
        retryPolicy: existing.retryPolicy,
        nextRunAt,
      })
      .returning();

    return reply.code(201).send({ workflow: publicWorkflow(created!) });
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

  app.post('/api/workflows/:id/runs/:runId/recover', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const params = z.object({ id: z.uuid(), runId: z.uuid() }).safeParse(request.params);
    const body = z
      .object({
        mode: z.enum(['retry_failed_steps', 'rerun_from_scratch']),
        confirmRerunWithWrites: z.boolean().optional(),
      })
      .strict()
      .safeParse(request.body ?? {});
    if (!params.success || !body.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Choose a valid recovery mode (retry_failed_steps or rerun_from_scratch).',
      });
    }

    const recovered = await ctx.workflowEngine.recoverFailedRun({
      runId: params.data.runId,
      workflowId: params.data.id,
      userId: auth.user.id,
      mode: body.data.mode,
      confirmRerunWithWrites: body.data.confirmRerunWithWrites,
    });

    const [wf] = await ctx.db
      .select()
      .from(workflows)
      .where(and(eq(workflows.id, recovered.run.workflowId), eq(workflows.userId, auth.user.id)))
      .limit(1);

    await ctx.dispatchWorkflowRun({
      runId: recovered.run.id,
      workflowId: recovered.run.workflowId,
      userId: auth.user.id,
      dispatchGeneration: recovered.run.dispatchGeneration,
      maxAttempts: Math.max(
        1,
        (wf?.retryPolicy?.maxAttempts ?? 3) + recovered.run.dispatchGeneration - recovered.run.attempt
      ),
      backoffMs: wf?.retryPolicy?.backoffMs,
    });

    const [latest] = await ctx.db
      .select()
      .from(workflowRuns)
      .where(and(eq(workflowRuns.id, recovered.run.id), eq(workflowRuns.userId, auth.user.id)))
      .limit(1);

    const stepRows = await ctx.db
      .select()
      .from(workflowStepRuns)
      .where(eq(workflowStepRuns.workflowRunId, recovered.run.id))
      .orderBy(asc(workflowStepRuns.stepIndex));

    const visibleSteps = stepRows.map(({ approvalHash: _hash, ...visible }) => visible);
    const activeRun = latest ?? recovered.run;
    return reply.header('Cache-Control', 'no-store').send({
      resumed: recovered.resumed,
      run: {
        ...activeRun,
        ...(wf ? { recovery: getRunRecoveryInfo(wf, activeRun, stepRows) } : {}),
      },
      steps: visibleSteps,
    });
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
    const [workflowRows, rows] = await Promise.all([
      ctx.db.select().from(workflows).where(and(eq(workflows.id, id), eq(workflows.userId, auth.user.id))).limit(1),
      ctx.db
        .select()
        .from(workflowRuns)
        .where(and(owner, cursor.data.run ? eq(workflowRuns.id,cursor.data.run) : undefined, before ? sql`(${workflowRuns.createdAt}, ${workflowRuns.id}) < (
          select created_at, id from workflow_runs where id = ${before} and workflow_id = ${id} and user_id = ${auth.user.id}
        )` : undefined))
        .orderBy(desc(workflowRuns.createdAt),desc(workflowRuns.id))
        .limit(31),
    ]);
    const workflow = workflowRows[0];
    const runs = rows.slice(0, 30);
    const runIds = runs.map((r) => r.id);
    const stepRows = runIds.length > 0
      ? await ctx.db
          .select()
          .from(workflowStepRuns)
          .where(inArray(workflowStepRuns.workflowRunId, runIds))
          .orderBy(asc(workflowStepRuns.stepIndex))
      : [];
    const rawStepsByRun = new Map<string, typeof stepRows>();
    const stepsByRun = new Map<string, Array<Omit<typeof workflowStepRuns.$inferSelect, 'approvalHash'>>>();
    for (const row of stepRows) {
      let rawList = rawStepsByRun.get(row.workflowRunId);
      if (!rawList) {
        rawList = [];
        rawStepsByRun.set(row.workflowRunId, rawList);
      }
      rawList.push(row);

      const { approvalHash: _hash, ...visible } = row;
      let list = stepsByRun.get(visible.workflowRunId);
      if (!list) {
        list = [];
        stepsByRun.set(visible.workflowRunId, list);
      }
      list.push(visible);
    }

    const enriched = runs.map((run) => ({
      ...run,
      steps: stepsByRun.get(run.id) ?? [],
      ...(workflow ? { recovery: getRunRecoveryInfo(workflow, run, rawStepsByRun.get(run.id) ?? []) } : {}),
    }));

    return reply.send({ runs: enriched, next: rows.length > 30 ? runs.at(-1)?.id : null });
  });
}
