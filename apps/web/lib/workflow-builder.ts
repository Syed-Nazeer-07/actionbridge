import { useCallback, useRef, useState } from 'react';

export const WORKFLOW_EXPORT_SCHEMA_VERSION = 1;

export interface WorkflowDraftState {
  name: string;
  description: string;
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  steps: Array<Record<string, unknown>>;
  retryPolicy: {
    maxAttempts: number;
    backoffMs: number;
    backoffType: string;
  };
}

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  stepId?: string;
  stepIndex?: number;
  field?: string;
}

export interface WorkflowValidationReport {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface BuilderToolInfo {
  name: string;
  title: string;
  provider: string;
  actionType: 'read' | 'write' | 'destructive';
  connected: boolean;
  scopesSatisfied: boolean;
  inputJsonSchema?: {
    properties?: Record<
      string,
      { description?: string; type?: string; items?: { type?: string; anyOf?: { type?: string }[] } }
    >;
    required?: string[];
  };
}

export interface WorkflowVersionSnapshot {
  version: number;
  savedAt: string;
  summary: string;
  name: string;
  description: string;
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  steps: Array<Record<string, unknown>>;
  retryPolicy: {
    maxAttempts: number;
    backoffMs: number;
    backoffType: string;
  };
  stepCount: number;
  definitionHash: string;
}

export interface WorkflowExportBundle {
  schemaVersion: number;
  exportedAt: string;
  workflow: WorkflowDraftState;
}

export interface NodeExecutionState {
  stepId: string;
  status: string;
  label: string;
  tone: 'ok' | 'deny' | 'wait' | 'neutral';
  durationMs?: number | null;
  errorMessage?: string | null;
  detail?: unknown;
}

const VALID_TRIGGER_TYPES = new Set([
  'manual',
  'schedule',
  'webhook_github',
  'webhook_slack',
  'webhook_incoming',
]);
const VALID_STEP_TYPES = new Set(['action', 'http', 'transform', 'condition']);
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const AUTOSAVE_PREFIX = 'ab:workflow-draft:';
const HTTPS_FIXED_HOST = /^https:\/\/[^/?#{}\\@\s]+(?=[/?#]|$)/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeTriggerConfig(config: Record<string, unknown> | undefined): Record<string, unknown> {
  const source = isPlainObject(config) ? config : {};
  const { hookHash: _hash, hookCreatedAt: _created, _versions: _versions, ...rest } = source;
  return rest;
}

function sanitizeStepsForPortableDraft(steps: Array<Record<string, unknown>>): {
  steps: Array<Record<string, unknown>>;
  sanitizedWriteCount: number;
} {
  let sanitizedWriteCount = 0;
  const next = steps.map((step) => {
    const clone = structuredClone(step);
    if ((clone.type === 'action' || clone.type === 'http') && clone.allowAutomatedWrite === true) {
      sanitizedWriteCount += 1;
      clone.allowAutomatedWrite = false;
      clone.requireRunApproval = true;
    }
    return clone;
  });
  return { steps: next, sanitizedWriteCount };
}

export function exportWorkflowBundle(draft: WorkflowDraftState): WorkflowExportBundle {
  const { steps } = sanitizeStepsForPortableDraft(draft.steps);
  return {
    schemaVersion: WORKFLOW_EXPORT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    workflow: {
      name: draft.name.trim() || 'Untitled workflow',
      description: draft.description ?? '',
      triggerType: draft.triggerType,
      triggerConfig: sanitizeTriggerConfig(draft.triggerConfig),
      steps,
      retryPolicy: {
        maxAttempts: Math.max(1, Math.min(10, Number(draft.retryPolicy?.maxAttempts) || 3)),
        backoffMs: Math.max(10, Math.min(60_000, Number(draft.retryPolicy?.backoffMs) || 1000)),
        backoffType: draft.retryPolicy?.backoffType === 'fixed' ? 'fixed' : 'exponential',
      },
    },
  };
}

export function parseImportedWorkflow(
  rawJson: string
): { ok: true; draft: WorkflowDraftState; sanitizedWriteCount: number } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'File content is not valid JSON.' };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Workflow import must be a JSON object.' };
  }

  const candidate = isPlainObject(parsed.workflow) ? parsed.workflow : parsed;
  if (
    parsed.schemaVersion !== undefined &&
    Number(parsed.schemaVersion) !== WORKFLOW_EXPORT_SCHEMA_VERSION
  ) {
    return {
      ok: false,
      error: `Unsupported schemaVersion "${String(parsed.schemaVersion)}". Expected version ${WORKFLOW_EXPORT_SCHEMA_VERSION}.`,
    };
  }

  const triggerType =
    typeof candidate.triggerType === 'string' && VALID_TRIGGER_TYPES.has(candidate.triggerType)
      ? candidate.triggerType
      : null;
  if (!triggerType) {
    return {
      ok: false,
      error: 'Workflow must specify a supported triggerType (manual, schedule, webhook_github, webhook_slack, or webhook_incoming).',
    };
  }

  if (!Array.isArray(candidate.steps) || candidate.steps.length === 0 || candidate.steps.length > 20) {
    return {
      ok: false,
      error: 'Workflow steps must be a non-empty array with at most 20 steps.',
    };
  }

  const seenIds = new Set<string>();
  const validatedSteps: Array<Record<string, unknown>> = [];

  for (let i = 0; i < candidate.steps.length; i++) {
    const rawStep = candidate.steps[i];
    if (!isPlainObject(rawStep)) {
      return { ok: false, error: `Step ${i + 1} must be an object.` };
    }
    const id = typeof rawStep.id === 'string' ? rawStep.id : '';
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || RESERVED_KEYS.has(id) || seenIds.has(id)) {
      return { ok: false, error: `Step ${i + 1} has a missing, duplicate, or invalid step ID.` };
    }
    seenIds.add(id);

    const type = typeof rawStep.type === 'string' ? rawStep.type : '';
    if (!VALID_STEP_TYPES.has(type)) {
      return { ok: false, error: `Step ${i + 1} has unsupported type "${type}".` };
    }

    if (type === 'action' && isPlainObject(rawStep.inputMapping)) {
      if (
        Object.hasOwn(rawStep.inputMapping, '_approvalId') ||
        Object.hasOwn(rawStep.inputMapping, '_idempotencyKey') ||
        Object.keys(rawStep.inputMapping).some((k) => RESERVED_KEYS.has(k))
      ) {
        return {
          ok: false,
          error: `Step ${i + 1} contains reserved execution metadata in inputMapping.`,
        };
      }
    }

    validatedSteps.push(rawStep);
  }

  const { steps, sanitizedWriteCount } = sanitizeStepsForPortableDraft(validatedSteps);
  const rawRetry = isPlainObject(candidate.retryPolicy) ? candidate.retryPolicy : {};

  return {
    ok: true,
    sanitizedWriteCount,
    draft: {
      name:
        typeof candidate.name === 'string' && candidate.name.trim()
          ? candidate.name.trim().slice(0, 160)
          : 'Imported automation',
      description: typeof candidate.description === 'string' ? candidate.description.slice(0, 1000) : '',
      triggerType,
      triggerConfig: sanitizeTriggerConfig(
        isPlainObject(candidate.triggerConfig) ? candidate.triggerConfig : undefined
      ),
      steps,
      retryPolicy: {
        maxAttempts: Math.max(1, Math.min(10, Number(rawRetry.maxAttempts) || 3)),
        backoffMs: Math.max(10, Math.min(60_000, Number(rawRetry.backoffMs) || 1000)),
        backoffType: rawRetry.backoffType === 'fixed' ? 'fixed' : 'exponential',
      },
    },
  };
}

function collectStepReferences(step: Record<string, unknown>): string[] {
  const payload = JSON.stringify(
    step.type === 'http'
      ? [step.url, step.body]
      : step.type === 'action'
        ? step.inputMapping
        : step.type === 'transform'
          ? step.outputTemplate
          : {}
  );
  const refs = new Set<string>();
  for (const match of payload.matchAll(/\{\{\s*steps\.([A-Za-z0-9_-]+)(?=\.|\[|\s*\}\})/g)) {
    if (match[1]) refs.add(match[1]);
  }
  if (Array.isArray(step.rules)) {
    for (const rule of step.rules) {
      if (isPlainObject(rule) && typeof rule.path === 'string') {
        const m = /^steps\.([A-Za-z0-9_-]+)(?=\.|\[|$)/.exec(rule.path);
        if (m?.[1]) refs.add(m[1]);
      }
    }
  }
  return Array.from(refs);
}

function isSimpleValidCron(cron: unknown): boolean {
  if (typeof cron !== 'string') return false;
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  return parts.every((part) => /^(\*|\*\/\d+|\d+(-\d+)?(,\d+(-\d+)?)*)$/.test(part));
}

export function validateWorkflowDraft(
  draft: {
    name: string;
    triggerType: string;
    triggerConfig?: Record<string, unknown> | null;
    steps: Array<Record<string, unknown>> | null;
  },
  tools: BuilderToolInfo[] = []
): WorkflowValidationReport {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!draft.name.trim()) {
    errors.push({
      severity: 'error',
      code: 'MISSING_NAME',
      field: 'name',
      message: 'Enter an automation name before saving.',
    });
  }

  if (draft.triggerType === 'schedule') {
    const cron = draft.triggerConfig?.cron;
    if (!isSimpleValidCron(cron)) {
      errors.push({
        severity: 'error',
        code: 'INVALID_SCHEDULE',
        field: 'triggerConfig',
        message: 'Schedule requires a valid five-field UTC cron expression.',
      });
    }
  }

  if (!draft.steps) {
    errors.push({
      severity: 'error',
      code: 'INVALID_JSON',
      field: 'steps',
      message: 'Fix the JSON syntax error in the step definition.',
    });
    return { valid: false, errors, warnings };
  }

  if (draft.steps.length === 0) {
    errors.push({
      severity: 'error',
      code: 'EMPTY_STEPS',
      field: 'steps',
      message: 'Add at least one step to the workflow.',
    });
  } else if (draft.steps.length > 20) {
    errors.push({
      severity: 'error',
      code: 'TOO_MANY_STEPS',
      field: 'steps',
      message: 'Workflows can contain at most 20 steps.',
    });
  }

  const toolMap = new Map(tools.map((t) => [t.name, t]));
  const seenIds = new Set<string>();
  const availableIds = new Set<string>();

  for (let index = 0; index < draft.steps.length; index++) {
    const step = draft.steps[index]!;
    const stepId = typeof step.id === 'string' ? step.id : '';
    const stepLabel = String(step.name || `Step ${index + 1}`);

    if (!/^[A-Za-z0-9_-]{1,64}$/.test(stepId) || RESERVED_KEYS.has(stepId)) {
      errors.push({
        severity: 'error',
        code: 'INVALID_STEP_ID',
        stepId: stepId || undefined,
        stepIndex: index,
        field: 'id',
        message: `Step ${index + 1} needs a safe identifier using letters, numbers, "-" or "_".`,
      });
    } else if (seenIds.has(stepId)) {
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_STEP_ID',
        stepId,
        stepIndex: index,
        field: 'id',
        message: `Step ${index + 1} reuses ID "${stepId}". Each step ID must be unique.`,
      });
    }
    if (stepId) seenIds.add(stepId);

    for (const ref of collectStepReferences(step)) {
      if (!availableIds.has(ref)) {
        errors.push({
          severity: 'error',
          code: 'FORWARD_OR_UNKNOWN_REF',
          stepId,
          stepIndex: index,
          message: `Step ${index + 1} ("${stepLabel}") references "{{steps.${ref}}}" before it runs.`,
        });
      }
    }

    if (step.type === 'action') {
      const provider = typeof step.provider === 'string' ? step.provider : '';
      const toolName = typeof step.toolName === 'string' ? step.toolName : '';
      const mapping = isPlainObject(step.inputMapping) ? step.inputMapping : {};

      if (!provider || !toolName) {
        errors.push({
          severity: 'error',
          code: 'INCOMPLETE_ACTION',
          stepId,
          stepIndex: index,
          message: `Step ${index + 1} ("${stepLabel}") needs both an app and an action selected.`,
        });
      } else if (tools.length > 0) {
        const tool = toolMap.get(toolName);
        if (!tool || tool.provider !== provider) {
          errors.push({
            severity: 'error',
            code: 'UNKNOWN_TOOL',
            stepId,
            stepIndex: index,
            message: `Step ${index + 1} ("${stepLabel}") uses an unknown or mismatched tool "${toolName}".`,
          });
        } else {
          if (tool.actionType === 'destructive') {
            errors.push({
              severity: 'error',
              code: 'DESTRUCTIVE_FORBIDDEN',
              stepId,
              stepIndex: index,
              message: `Step ${index + 1} ("${stepLabel}") is destructive and cannot be automated.`,
            });
          } else if (tool.actionType === 'write') {
            const modes =
              Number(step.allowAutomatedWrite === true) + Number(step.requireRunApproval === true);
            if (modes !== 1) {
              errors.push({
                severity: 'error',
                code: 'WRITE_MODE_REQUIRED',
                stepId,
                stepIndex: index,
                message: `Step ${index + 1} ("${stepLabel}") needs an explicit write authorization mode.`,
              });
            }
          }

          const requiredFields = tool.inputJsonSchema?.required ?? [];
          for (const reqField of requiredFields) {
            const val = mapping[reqField];
            if (val === undefined || val === null || val === '') {
              errors.push({
                severity: 'error',
                code: 'MISSING_REQUIRED_INPUT',
                stepId,
                stepIndex: index,
                field: reqField,
                message: `Step ${index + 1} ("${stepLabel}") is missing required input "${reqField}".`,
              });
            }
          }

          if (!tool.connected) {
            warnings.push({
              severity: 'warning',
              code: 'PROVIDER_DISCONNECTED',
              stepId,
              stepIndex: index,
              message: `Connect ${provider} in Apps before running step ${index + 1} ("${stepLabel}").`,
            });
          } else if (!tool.scopesSatisfied) {
            warnings.push({
              severity: 'warning',
              code: 'MISSING_SCOPES',
              stepId,
              stepIndex: index,
              message: `Step ${index + 1} ("${stepLabel}") requires additional permissions in Apps.`,
            });
          }
        }
      }

      if (
        Object.values(mapping).some(
          (v) => typeof v === 'string' && /^(?:C_GENERAL_REPLACE_ME|REPLACE_[A-Z_]+|srv-REPLACE_ME|@replace_chat_id)$/i.test(v.trim())
        )
      ) {
        errors.push({
          severity: 'error',
          code: 'PLACEHOLDER_DESTINATION',
          stepId,
          stepIndex: index,
          message: `Step ${index + 1} ("${stepLabel}") still contains a template placeholder destination.`,
        });
      }
      if (Object.hasOwn(mapping, '_approvalId') || Object.hasOwn(mapping, '_idempotencyKey')) {
        errors.push({
          severity: 'error',
          code: 'RESERVED_METADATA',
          stepId,
          stepIndex: index,
          message: `Step ${index + 1} ("${stepLabel}") cannot define reserved execution metadata.`,
        });
      }
    } else if (step.type === 'http') {
      const method = String(step.method ?? 'GET');
      const url = typeof step.url === 'string' ? step.url : '';
      if (!HTTPS_FIXED_HOST.test(url)) {
        errors.push({
          severity: 'error',
          code: 'INVALID_HTTP_URL',
          stepId,
          stepIndex: index,
          field: 'url',
          message: `API step ${index + 1} ("${stepLabel}") must start with https:// and a fixed host.`,
        });
      }
      const isWrite = method !== 'GET';
      const modes =
        Number(step.allowAutomatedWrite === true) + Number(step.requireRunApproval === true);
      if (isWrite ? modes !== 1 : step.requireRunApproval === true) {
        errors.push({
          severity: 'error',
          code: 'WRITE_MODE_REQUIRED',
          stepId,
          stepIndex: index,
          message: `API step ${index + 1} ("${stepLabel}") needs an explicit write authorization mode.`,
        });
      }
    } else if (step.type === 'condition') {
      const rules = Array.isArray(step.rules) ? step.rules : [];
      if (rules.length === 0) {
        errors.push({
          severity: 'error',
          code: 'EMPTY_CONDITION_RULES',
          stepId,
          stepIndex: index,
          message: `Condition step ${index + 1} ("${stepLabel}") needs at least one rule.`,
        });
      }
    }

    if (stepId) availableIds.add(stepId);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function autosaveKeyForWorkflow(workflowId: string | null): string {
  return `${AUTOSAVE_PREFIX}${workflowId ?? 'new'}`;
}

export interface AutosavedDraftRecord {
  savedAt: string;
  draft: WorkflowDraftState;
}

export function loadAutosavedDraft(workflowId: string | null): AutosavedDraftRecord | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(autosaveKeyForWorkflow(workflowId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed) || typeof parsed.savedAt !== 'string' || !isPlainObject(parsed.draft)) {
      return null;
    }
    return parsed as unknown as AutosavedDraftRecord;
  } catch {
    return null;
  }
}

export function saveAutosavedDraft(workflowId: string | null, draft: WorkflowDraftState): string | null {
  const savedAt = new Date().toISOString();
  if (typeof window === 'undefined') return null;
  try {
    const record: AutosavedDraftRecord = { savedAt, draft };
    window.localStorage.setItem(autosaveKeyForWorkflow(workflowId), JSON.stringify(record));
    return savedAt;
  } catch {
    return null;
  }
}

export function clearAutosavedDraft(workflowId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(autosaveKeyForWorkflow(workflowId));
  } catch {
    /* ignore storage errors */
  }
}

export function mapPreviewToExecutionStates(
  previewSteps: Array<{ id: string; name?: string; status: string; detail?: unknown }>
): Record<string, NodeExecutionState> {
  const out: Record<string, NodeExecutionState> = {};
  for (const step of previewSteps) {
    let label = step.status.replaceAll('_', ' ');
    let tone: NodeExecutionState['tone'] = 'neutral';
    if (
      step.status === 'transformed' ||
      step.status === 'condition_true' ||
      step.status === 'sample_read'
    ) {
      tone = 'ok';
      label =
        step.status === 'transformed'
          ? 'Transformed'
          : step.status === 'condition_true'
            ? 'True branch'
            : 'Sample read';
    } else if (
      step.status === 'action_not_executed' ||
      step.status === 'condition_false' ||
      step.status === 'skipped'
    ) {
      tone = 'wait';
      label =
        step.status === 'action_not_executed'
          ? 'Ready (dry-run)'
          : step.status === 'condition_false'
            ? 'False branch'
            : 'Skipped';
    } else if (step.status === 'invalid_action_input' || step.status === 'not_reached') {
      tone = step.status === 'invalid_action_input' ? 'deny' : 'neutral';
      label = step.status === 'invalid_action_input' ? 'Invalid input' : 'Not reached';
    }
    out[step.id] = {
      stepId: step.id,
      status: step.status,
      label,
      tone,
      detail: step.detail,
    };
  }
  return out;
}

export function mapRunToExecutionStates(
  runSteps: Array<{
    stepId: string;
    status: string;
    durationMs?: number | null;
    errorMessage?: string | null;
  }>
): Record<string, NodeExecutionState> {
  const out: Record<string, NodeExecutionState> = {};
  for (const step of runSteps) {
    let tone: NodeExecutionState['tone'] = 'neutral';
    let label = step.status.replaceAll('_', ' ');
    if (step.status === 'succeeded' || step.status === 'approval_granted') {
      tone = 'ok';
      label = step.status === 'succeeded' ? 'Succeeded' : 'Approved';
    } else if (
      step.status === 'failed' ||
      step.status === 'approval_denied' ||
      step.status === 'approval_expired'
    ) {
      tone = 'deny';
      label =
        step.status === 'failed'
          ? 'Failed'
          : step.status === 'approval_denied'
            ? 'Declined'
            : 'Expired';
    } else if (
      step.status === 'awaiting_approval' ||
      step.status === 'executing' ||
      step.status === 'running' ||
      step.status === 'skipped'
    ) {
      tone = step.status === 'skipped' ? 'neutral' : 'wait';
      label =
        step.status === 'awaiting_approval'
          ? 'Needs approval'
          : step.status === 'skipped'
            ? 'Skipped'
            : 'Running';
    }
    out[step.stepId] = {
      stepId: step.stepId,
      status: step.status,
      label,
      tone,
      durationMs: step.durationMs ?? null,
      errorMessage: step.errorMessage ?? null,
    };
  }
  return out;
}

const MAX_UNDO_HISTORY = 50;

export function useWorkflowHistory(initialSnapshot: string) {
  const initialState = { past: [] as string[], current: initialSnapshot, future: [] as string[] };
  const stateRef = useRef(initialState);
  const [state, setState] = useState(initialState);

  const push = useCallback((next: string) => {
    const prev = stateRef.current;
    if (prev.current === next) return;
    const past = [...prev.past, prev.current].slice(-MAX_UNDO_HISTORY);
    const updated = { past, current: next, future: [] as string[] };
    stateRef.current = updated;
    setState(updated);
  }, []);

  const undo = useCallback((): string | null => {
    const prev = stateRef.current;
    if (prev.past.length === 0) return null;
    const previous = prev.past[prev.past.length - 1]!;
    const updated = {
      past: prev.past.slice(0, -1),
      current: previous,
      future: [prev.current, ...prev.future].slice(0, MAX_UNDO_HISTORY),
    };
    stateRef.current = updated;
    setState(updated);
    return previous;
  }, []);

  const redo = useCallback((): string | null => {
    const prev = stateRef.current;
    if (prev.future.length === 0) return null;
    const next = prev.future[0]!;
    const updated = {
      past: [...prev.past, prev.current].slice(-MAX_UNDO_HISTORY),
      current: next,
      future: prev.future.slice(1),
    };
    stateRef.current = updated;
    setState(updated);
    return next;
  }, []);

  const reset = useCallback((snapshot: string) => {
    const updated = { past: [], current: snapshot, future: [] };
    stateRef.current = updated;
    setState(updated);
  }, []);

  return {
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    historyDepth: state.past.length,
    push,
    undo,
    redo,
    reset,
  };
}
