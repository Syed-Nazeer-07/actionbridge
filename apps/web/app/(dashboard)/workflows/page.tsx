'use client';

import {
  CheckCircle2,
  Copy,
  Download,
  History,
  Redo2,
  ShieldAlert,
  Undo2,
  Upload,
} from 'lucide-react';
import { lateRun, overdueBy } from '@/lib/late';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useConfirm } from '@/components/app/ConfirmProvider';
import { PageHeader, Tag, ago } from '@/components/app/ui';
import { MoreMenu } from '@/components/app/MoreMenu';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { PageSkeleton } from '@/components/Skeleton';
import { GitHubWebhookSetup } from '@/components/GitHubWebhookSetup';
import { IncomingWebhookSetup } from '@/components/IncomingWebhookSetup';
import { WorkflowStepEditor } from '@/components/WorkflowStepEditor';
import {
  WorkflowImportModal,
  WorkflowVersionsModal,
} from '@/components/WorkflowVersionModal';
import {
  WorkflowTemplateLibrary,
  type EnrichedWorkflowTemplate,
} from '@/components/WorkflowTemplateLibrary';
import { useToast } from '@/components/ToastProvider';
import { ApiClientError, apiFetch } from '@/lib/api';
import {
  clearAutosavedDraft,
  exportWorkflowBundle,
  loadAutosavedDraft,
  mapPreviewToExecutionStates,
  mapRunToExecutionStates,
  saveAutosavedDraft,
  useWorkflowHistory,
  validateWorkflowDraft,
  type AutosavedDraftRecord,
  type BuilderToolInfo,
  type NodeExecutionState,
  type WorkflowDraftState,
  type WorkflowValidationReport,
  type WorkflowVersionSnapshot,
} from '@/lib/workflow-builder';
import {
  TRIGGER_OPTIONS,
  WEEKDAYS,
  describeSteps,
  describeTrigger,
  readSchedule,
  sampleFor,
  variablesFor,
  writeSchedule,
  type TriggerType,
} from '@/lib/workflow-triggers';

type WorkflowTemplate = EnrichedWorkflowTemplate;

interface WorkflowItem {
  nextRunAt?: string | null;
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  paused: boolean;
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  steps: unknown[];
  retryPolicy: { maxAttempts: number; backoffMs: number; backoffType: string };
  lastRunAt: string | null;
}

interface WorkflowRunItem {
  startedAt?: string | null;
  triggerPayload?: Record<string, unknown>;
  id: string;
  status: string;
  triggerSource: string;
  attempt: number;
  errorMessage: string | null;
  createdAt: string;
  reconciledAt?: string | null;
  reconciliationNote?: string | null;
  steps: Array<{
    stepId: string;
    stepType: string;
    status: string;
    durationMs: number | null;
    errorMessage: string | null;
    attempt?: number;
    approvalSummary?: string | null;
    approvalExpiresAt?: string | null;
    approvalDecidedAt?: string | null;
    approvalConsumedAt?: string | null;
    inputSnapshot?: Record<string, unknown>;
  }>;
  recovery?: {
    canRetryFailedSteps: boolean;
    canRerunFromScratch: boolean;
    canReconcile: boolean;
    requiresWriteConfirmation: boolean;
    succeededStepCount: number;
    failedStepId: string | null;
    reason: string | null;
  };
}

function readPath(value: unknown, path: string): string {
  const found = path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined,
      value
    );
  return found === undefined || found === null ? '' : String(found);
}

// Returns the sample with one field changed, keeping anything else typed into the raw JSON.
function writePath(source: Record<string, unknown>, path: string, value: string | number) {
  const next = structuredClone(source);
  const keys = path.split('.');
  let node = next;
  for (const key of keys.slice(0, -1)) {
    if (!node[key] || typeof node[key] !== 'object') node[key] = {};
    node = node[key] as Record<string, unknown>;
  }
  node[keys.at(-1)!] = value;
  return next;
}

function safeParseSteps(raw: string): Array<Record<string, unknown>> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !Array.isArray(parsed) ||
      parsed.some((step) => !step || typeof step !== 'object' || Array.isArray(step))
    ) {
      return null;
    }
    return parsed as Array<Record<string, unknown>>;
  } catch {
    return null;
  }
}

export default function WorkflowsPage() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const [cronCustom, setCronCustom] = useState(false);
  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<WorkflowItem[]>('workflows');
  const [templateSnapshot, saveTemplates] =
    useWorkspaceSnapshot<WorkflowTemplate[]>('workflow-templates');
  const [workflows, setWorkflows] = useState(() => snapshot ?? []);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused' | 'disabled'>('all');
  const [listRefreshing, setListRefreshing] = useState(false);
  const [listLoadFailed, setListLoadFailed] = useState(false);
  const [historyErrors, setHistoryErrors] = useState<Record<string, string>>({});
  const [historyLoading, setHistoryLoading] = useState<Record<string, boolean>>({});
  const historyRequests = useRef(new Set<string>());
  const previewRequest = useRef(0);
  const [templateLoadFailed, setTemplateLoadFailed] = useState(false);
  const [templates, setTemplates] = useState(() => templateSnapshot ?? []);
  const [runsByWorkflow, setRunsByWorkflow] = useState<Record<string, WorkflowRunItem[]>>({});
  const [openRuns, setOpenRuns] = useState<Record<string, boolean>>({});
  const [showBuilder, setShowBuilder] = useState(false);
  const [draftChanged, setDraftChanged] = useState(false);
  const savingDraft = useRef(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [fixtures, setFixtures] = useState('{}');
  const [cursors, setCursors] = useState<Record<string, string | null>>({});
  const [samplePayload, setSamplePayload] = useState('{"note":"Sample event"}');
  const [runPayloadId, setRunPayloadId] = useState<string | null>(null);
  const [manualPayload, setManualPayload] = useState('{"note":"Manual run from ActionBridge UI"}');
  const [preview, setPreview] = useState<Array<{
    id: string;
    name: string;
    status: string;
    detail?: unknown;
  }> | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [retryPolicy, setRetryPolicy] = useState({
    maxAttempts: 3,
    backoffMs: 1000,
    backoffType: 'exponential',
  });

  // Builder state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [triggerType, setTriggerType] = useState<TriggerType>('manual');
  const [triggerConfigJson, setTriggerConfigJson] = useState('{}');
  let scheduleConfig: Record<string, unknown> | null = null;
  try {
    const value: unknown = JSON.parse(triggerConfigJson);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      scheduleConfig = value as Record<string, unknown>;
    }
  } catch {
    /* Keep invalid JSON visible for the user to correct. */
  }
  const [stepsJson, setStepsJson] = useState(
    JSON.stringify(
      [
        {
          id: 'format',
          name: 'Format Payload',
          type: 'transform',
          outputTemplate: { message: 'Triggered at {{trigger.note}}' },
        },
      ],
      null,
      2
    )
  );

  // Phase 6 visual studio state
  const [editorMode, setEditorMode] = useState<'visual' | 'canvas' | 'json'>('visual');
  const [selectedStepIndex, setSelectedStepIndex] = useState(0);
  const [toolsCatalog, setToolsCatalog] = useState<BuilderToolInfo[]>([]);
  const [serverValidation, setServerValidation] = useState<WorkflowValidationReport | null>(null);
  const [validatingServer, setValidatingServer] = useState(false);
  const [testingStepId, setTestingStepId] = useState<string | null>(null);
  const [stepTestResults, setStepTestResults] = useState<
    Record<string, { status: string; detail?: unknown }>
  >({});
  const [executionOverlay, setExecutionOverlay] = useState<'none' | 'preview' | string>('none');
  const [autosaveStatus, setAutosaveStatus] = useState<string | null>(null);
  const [pendingAutosave, setPendingAutosave] = useState<AutosavedDraftRecord | null>(null);
  const [versionsModalWorkflow, setVersionsModalWorkflow] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [versionsList, setVersionsList] = useState<WorkflowVersionSnapshot[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !snapshot);
  const [saving, setSaving] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [reviewConfirmed, setReviewConfirmed] = useState<Record<string, boolean>>({});
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);
  const [recoveringId, setRecoveringId] = useState<string | null>(null);
  const [decidingApproval, setDecidingApproval] = useState<string | null>(null);

  const serializeDraftSnapshot = useCallback(
    (override?: {
      name?: string;
      description?: string;
      triggerType?: TriggerType;
      triggerConfigJson?: string;
      stepsJson?: string;
      retryPolicy?: { maxAttempts: number; backoffMs: number; backoffType: string };
    }) =>
      JSON.stringify({
        name: override?.name ?? name,
        description: override?.description ?? description,
        triggerType: override?.triggerType ?? triggerType,
        triggerConfigJson: override?.triggerConfigJson ?? triggerConfigJson,
        stepsJson: override?.stepsJson ?? stepsJson,
        retryPolicy: override?.retryPolicy ?? retryPolicy,
      }),
    [name, description, triggerType, triggerConfigJson, stepsJson, retryPolicy]
  );

  const historyStack = useWorkflowHistory(serializeDraftSnapshot());
  const skipHistoryPushRef = useRef(false);

  const applySerializedSnapshot = useCallback((serialized: string) => {
    try {
      const parsed = JSON.parse(serialized) as {
        name: string;
        description: string;
        triggerType: TriggerType;
        triggerConfigJson: string;
        stepsJson: string;
        retryPolicy: { maxAttempts: number; backoffMs: number; backoffType: string };
      };
      skipHistoryPushRef.current = true;
      setName(parsed.name);
      setDescription(parsed.description);
      setTriggerType(parsed.triggerType);
      setTriggerConfigJson(parsed.triggerConfigJson);
      setStepsJson(parsed.stepsJson);
      setRetryPolicy(parsed.retryPolicy);
      setDraftChanged(true);
    } catch {
      /* ignore */
    }
  }, []);

  const handleUndo = useCallback(() => {
    const prev = historyStack.undo();
    if (prev) applySerializedSnapshot(prev);
  }, [historyStack, applySerializedSnapshot]);

  const handleRedo = useCallback(() => {
    const next = historyStack.redo();
    if (next) applySerializedSnapshot(next);
  }, [historyStack, applySerializedSnapshot]);

  useEffect(() => {
    if (!showBuilder) return;
    if (skipHistoryPushRef.current) {
      skipHistoryPushRef.current = false;
      return;
    }
    historyStack.push(serializeDraftSnapshot());
  }, [
    showBuilder,
    name,
    description,
    triggerType,
    triggerConfigJson,
    stepsJson,
    retryPolicy,
    historyStack,
    serializeDraftSnapshot,
  ]);

  useEffect(() => {
    if (!showBuilder) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        handleUndo();
      } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
        event.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showBuilder, handleUndo, handleRedo]);

  // Autosave unsaved changes locally in the browser
  useEffect(() => {
    if (!showBuilder || !draftChanged) return;
    const timer = window.setTimeout(() => {
      const steps = safeParseSteps(stepsJson);
      if (!steps) return;
      const savedAt = saveAutosavedDraft(editingId, {
        name,
        description,
        triggerType,
        triggerConfig: scheduleConfig ?? {},
        steps,
        retryPolicy,
      });
      if (savedAt) {
        setAutosaveStatus(
          `Draft autosaved · ${new Date(savedAt).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })}`
        );
      }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [
    showBuilder,
    draftChanged,
    editingId,
    name,
    description,
    triggerType,
    stepsJson,
    retryPolicy,
    scheduleConfig,
  ]);

  const loadWorkflows = async (signal?: AbortSignal) => {
    const result = await apiFetch<{ workflows: WorkflowItem[] }>('/api/workflows', { signal });
    if (signal?.aborted) return;
    setWorkflows(result.workflows);
    saveSnapshot(result.workflows);
    setListLoadFailed(false);
  };

  const loadTemplates = async (signal?: AbortSignal) => {
    setTemplateLoadFailed(false);
    try {
      const { templates } = await apiFetch<{ templates: WorkflowTemplate[] }>(
        '/api/workflows/templates',
        { signal }
      );
      if (signal?.aborted) return;
      setTemplates(templates);
      saveTemplates(templates);
    } catch {
      if (!signal?.aborted) setTemplateLoadFailed(true);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    void loadWorkflows(signal)
      .catch((error) => {
        if (signal.aborted) return;
        setListLoadFailed(true);
        setError(error instanceof ApiClientError ? error.message : 'Unable to load workflows.');
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    void loadTemplates(signal);
    return () => controller.abort();
  }, []);

  const resetConsent = (steps: unknown[]) =>
    steps.map((step) => {
      if (
        step &&
        typeof step === 'object' &&
        ['action', 'http'].includes(String((step as Record<string, unknown>).type))
      ) {
        return { ...step, allowAutomatedWrite: false };
      }
      return step;
    });

  useEffect(() => {
    previewRequest.current += 1;
    setPreview(null);
    setPreviewError(null);
    setPreviewBusy(false);
    setStepTestResults({});
    setServerValidation(null);
    return () => {
      previewRequest.current += 1;
    };
  }, [stepsJson, samplePayload, fixtures, showBuilder]);

  const closeBuilder = async () => {
    if (savingDraft.current) return;
    if (
      draftChanged &&
      !(await confirm({
        title: 'Discard changes?',
        body: 'Discard your unsaved workflow changes?',
        action: 'Discard',
        cancel: 'Keep editing',
        danger: true,
      }))
    ) {
      return;
    }
    clearAutosavedDraft(editingId);
    setAutosaveStatus(null);
    setPendingAutosave(null);
    setDraftChanged(false);
    setShowBuilder(false);
  };

  useEffect(() => {
    if (!showBuilder || !draftChanged) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const beforeNavigate = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (
        !(link instanceof HTMLAnchorElement) ||
        (link.target && link.target !== '_self') ||
        link.hasAttribute('download')
      ) {
        return;
      }
      const destination = new URL(link.href);
      if (destination.origin !== location.origin || destination.pathname === location.pathname) return;
      if (!window.confirm('Leave the workflow editor and discard your unsaved changes?')) {
        event.preventDefault();
        event.stopPropagation();
      } else {
        window.removeEventListener('beforeunload', beforeUnload);
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', beforeNavigate, true);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', beforeNavigate, true);
    };
  }, [showBuilder, draftChanged]);

  const loadRuns = useCallback(
    async (
      workflowId: string,
      forceOpen = true,
      background = false,
      before?: string,
      selected?: string
    ) => {
      if (historyRequests.current.has(workflowId)) return;
      historyRequests.current.add(workflowId);
      if (forceOpen) setOpenRuns((prev) => ({ ...prev, [workflowId]: true }));
      if (!background) setHistoryLoading((prev) => ({ ...prev, [workflowId]: true }));
      setHistoryErrors((prev) => ({ ...prev, [workflowId]: '' }));
      try {
        const res = await apiFetch<{ runs: WorkflowRunItem[]; next?: string }>(
          `/api/workflows/${workflowId}/runs${selected ? '?run=' + selected : before ? '?before=' + before : ''}`
        );
        setCursors((prev) => ({ ...prev, [workflowId]: res.next ?? null }));
        setRunsByWorkflow((prev) => ({
          ...prev,
          [workflowId]: before ? [...(prev[workflowId] ?? []), ...res.runs] : res.runs,
        }));
      } catch (err) {
        setHistoryErrors((prev) => ({
          ...prev,
          [workflowId]: err instanceof Error ? err.message : 'Unable to load runs.',
        }));
      } finally {
        historyRequests.current.delete(workflowId);
        if (!background) setHistoryLoading((prev) => ({ ...prev, [workflowId]: false }));
      }
    },
    []
  );

  // These open the editor from the list, which is hidden while a draft is open.
  const openNewWorkflow = () => {
    setCronCustom(false);
    const nextSample = JSON.stringify(sampleFor('manual'), null, 2);
    const initialSteps = JSON.stringify(
      [
        {
          id: 'format',
          name: 'Format Payload',
          type: 'transform',
          outputTemplate: { message: 'Triggered at {{trigger.note}}' },
        },
      ],
      null,
      2
    );
    const initialRetry = { maxAttempts: 3, backoffMs: 1000, backoffType: 'exponential' };
    setSamplePayload(nextSample);
    setDraftChanged(false);
    setEditingId(null);
    setFixtures('{}');
    setName('');
    setDescription('');
    setTriggerType('manual');
    setTriggerConfigJson('{}');
    setStepsJson(initialSteps);
    setRetryPolicy(initialRetry);
    setEditorMode('visual');
    setSelectedStepIndex(0);
    setExecutionOverlay('none');
    setAutosaveStatus(null);
    setPendingAutosave(loadAutosavedDraft(null));
    skipHistoryPushRef.current = true;
    historyStack.reset(
      serializeDraftSnapshot({
        name: '',
        description: '',
        triggerType: 'manual',
        triggerConfigJson: '{}',
        stepsJson: initialSteps,
        retryPolicy: initialRetry,
      })
    );
    setShowBuilder(true);
  };

  const editWorkflow = (
    wf: WorkflowItem,
    duplicate = false,
    options?: { mode?: 'visual' | 'canvas' | 'json'; runId?: string }
  ) => {
    setCronCustom(false);
    const nextSample = JSON.stringify(sampleFor(wf.triggerType), null, 2);
    const nextName = duplicate ? 'Copy of ' + wf.name : wf.name;
    const nextTriggerType = wf.triggerType as TriggerType;
    const nextTriggerConfigJson = JSON.stringify(wf.triggerConfig, null, 2);
    const nextStepsJson = JSON.stringify(resetConsent(wf.steps), null, 2);
    const nextEditingId = duplicate ? null : wf.id;

    setSamplePayload(nextSample);
    setDraftChanged(duplicate);
    setFixtures('{}');
    setEditingId(nextEditingId);
    setName(nextName);
    setDescription(wf.description);
    setTriggerType(nextTriggerType);
    setTriggerConfigJson(nextTriggerConfigJson);
    setStepsJson(nextStepsJson);
    setRetryPolicy(wf.retryPolicy);
    setEditorMode(options?.mode ?? 'visual');
    setSelectedStepIndex(0);
    setExecutionOverlay(options?.runId ?? 'none');
    setAutosaveStatus(null);
    setPendingAutosave(nextEditingId ? loadAutosavedDraft(nextEditingId) : null);
    skipHistoryPushRef.current = true;
    historyStack.reset(
      serializeDraftSnapshot({
        name: nextName,
        description: wf.description,
        triggerType: nextTriggerType,
        triggerConfigJson: nextTriggerConfigJson,
        stepsJson: nextStepsJson,
        retryPolicy: wf.retryPolicy,
      })
    );
    setShowBuilder(true);
    if (nextEditingId) {
      void loadRuns(nextEditingId, false, true);
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const loadDraftIntoBuilder = (
    draft: WorkflowDraftState,
    options?: { markChanged?: boolean; mode?: 'visual' | 'canvas' | 'json'; targetEditingId?: string | null }
  ) => {
    const nextTriggerType = (draft.triggerType || 'manual') as TriggerType;
    const nextTriggerConfigJson = JSON.stringify(draft.triggerConfig ?? {}, null, 2);
    const nextStepsJson = JSON.stringify(draft.steps ?? [], null, 2);
    const nextRetry = {
      maxAttempts: Number(draft.retryPolicy?.maxAttempts) || 3,
      backoffMs: Number(draft.retryPolicy?.backoffMs) || 1000,
      backoffType: draft.retryPolicy?.backoffType === 'fixed' ? 'fixed' : 'exponential',
    };
    setCronCustom(false);
    setSamplePayload(JSON.stringify(sampleFor(nextTriggerType), null, 2));
    if (options?.targetEditingId !== undefined) setEditingId(options.targetEditingId);
    setName(draft.name);
    setDescription(draft.description ?? '');
    setTriggerType(nextTriggerType);
    setTriggerConfigJson(nextTriggerConfigJson);
    setStepsJson(nextStepsJson);
    setRetryPolicy(nextRetry);
    setEditorMode(options?.mode ?? 'canvas');
    setSelectedStepIndex(0);
    setDraftChanged(options?.markChanged ?? true);
    setPendingAutosave(null);
    skipHistoryPushRef.current = true;
    historyStack.reset(
      serializeDraftSnapshot({
        name: draft.name,
        description: draft.description ?? '',
        triggerType: nextTriggerType,
        triggerConfigJson: nextTriggerConfigJson,
        stepsJson: nextStepsJson,
        retryPolicy: nextRetry,
      })
    );
    setShowBuilder(true);
  };

  const loadTemplateIntoBuilder = (tpl: WorkflowTemplate) => {
    setCronCustom(false);
    setEditingId(null);
    const sampleFixtures =
      tpl.sampleFixtures && Object.keys(tpl.sampleFixtures).length > 0
        ? tpl.sampleFixtures
        : {};
    const sampleTrigger =
      tpl.sampleTriggerPayload && Object.keys(tpl.sampleTriggerPayload).length > 0
        ? tpl.sampleTriggerPayload
        : null;
    setFixtures(JSON.stringify(sampleFixtures, null, 2));
    if (sampleTrigger) {
      setSamplePayload(JSON.stringify(sampleTrigger, null, 2));
    }
    loadDraftIntoBuilder(
      {
        name: tpl.name,
        description: tpl.description,
        triggerType: tpl.triggerType,
        triggerConfig: tpl.triggerConfig,
        steps: resetConsent(tpl.steps) as Array<Record<string, unknown>>,
        retryPolicy: tpl.retryPolicy,
      },
      { markChanged: true, mode: 'visual', targetEditingId: null }
    );
    toast.info(`Loaded "${tpl.name}" template.`);
  };

  const previewWorkflow = async () => {
    const request = ++previewRequest.current;
    setPreviewBusy(true);
    setPreviewError(null);
    setPreview(null);
    try {
      const response = await apiFetch<{
        steps: Array<{ id: string; name: string; status: string; detail?: unknown }>;
      }>('/api/workflows/preview', {
        method: 'POST',
        body: JSON.stringify({
          steps: JSON.parse(stepsJson),
          payload: JSON.parse(samplePayload),
          fixtures: JSON.parse(fixtures),
        }),
      });
      if (request === previewRequest.current) {
        setPreview(response.steps);
        setExecutionOverlay('preview');
      }
    } catch (error) {
      if (request === previewRequest.current) {
        setPreviewError(error instanceof Error ? error.message : 'Unable to preview workflow.');
      }
    } finally {
      if (request === previewRequest.current) setPreviewBusy(false);
    }
  };

  const testSingleStep = async (stepId: string) => {
    if (testingStepId) return;
    setTestingStepId(stepId);
    setPreviewError(null);
    try {
      const response = await apiFetch<{
        steps: Array<{ id: string; name: string; status: string; detail?: unknown }>;
        targetResult?: { id: string; name: string; status: string; detail?: unknown };
      }>('/api/workflows/preview', {
        method: 'POST',
        body: JSON.stringify({
          steps: JSON.parse(stepsJson),
          payload: JSON.parse(samplePayload),
          fixtures: JSON.parse(fixtures),
          targetStepId: stepId,
        }),
      });
      setPreview(response.steps);
      setExecutionOverlay('preview');
      if (response.targetResult) {
        setStepTestResults((prev) => ({ ...prev, [stepId]: response.targetResult! }));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to test step.';
      setPreviewError(msg);
      toast.error(msg);
    } finally {
      setTestingStepId(null);
    }
  };

  const runServerValidation = async () => {
    if (validatingServer) return;
    const steps = safeParseSteps(stepsJson);
    if (!steps) {
      toast.error('Fix JSON syntax errors before checking on the server.');
      return;
    }
    setValidatingServer(true);
    try {
      const report = await apiFetch<WorkflowValidationReport>('/api/workflows/validate', {
        method: 'POST',
        body: JSON.stringify({
          name,
          triggerType,
          triggerConfig: scheduleConfig ?? {},
          steps,
        }),
      });
      setServerValidation(report);
      if (report.valid && report.warnings.length === 0) {
        toast.success('Workflow validation passed with no issues.');
      } else if (report.valid) {
        toast.info(`Valid structure · ${report.warnings.length} connection warning(s).`);
      } else {
        toast.error(`Found ${report.errors.length} validation error(s).`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to validate workflow.');
    } finally {
      setValidatingServer(false);
    }
  };

  const createWorkflow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingDraft.current) return;
    savingDraft.current = true;
    setError(null);
    setMessage(null);
    setSaving(true);
    try {
      const triggerConfig = JSON.parse(triggerConfigJson || '{}');
      const steps = JSON.parse(stepsJson || '[]');
      const currentEditingId = editingId;
      await apiFetch(currentEditingId ? `/api/workflows/${currentEditingId}` : '/api/workflows', {
        method: currentEditingId ? 'PATCH' : 'POST',
        body: JSON.stringify({
          name,
          description,
          triggerType,
          triggerConfig,
          steps,
          retryPolicy,
        }),
      });
      clearAutosavedDraft(currentEditingId);
      setAutosaveStatus(null);
      setPendingAutosave(null);
      setDraftChanged(false);
      setShowBuilder(false);
      setName('');
      setDescription('');
      setMessage(currentEditingId ? 'Workflow updated.' : 'Workflow created.');
      setEditingId(null);
      toast.success('Workflow saved.');
      await loadWorkflows();
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Invalid workflow configuration.';
      setError(msg);
      toast.error(msg);
    } finally {
      savingDraft.current = false;
      setSaving(false);
    }
  };

  const duplicateWorkflowServer = async (wfId: string, wfName: string, openAfter = false) => {
    if (duplicatingId) return;
    setDuplicatingId(wfId);
    try {
      const res = await apiFetch<{ workflow: WorkflowItem }>(`/api/workflows/${wfId}/duplicate`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast.success(`Created "${res.workflow.name}".`);
      await loadWorkflows();
      if (openAfter) {
        editWorkflow(res.workflow, false, { mode: editorMode });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Unable to duplicate "${wfName}".`);
    } finally {
      setDuplicatingId(null);
    }
  };

  const openVersionsModal = async (wfId: string, wfName: string) => {
    setVersionsModalWorkflow({ id: wfId, name: wfName });
    setVersionsLoading(true);
    setVersionsError(null);
    setVersionsList([]);
    try {
      const res = await apiFetch<{ versions: WorkflowVersionSnapshot[] }>(
        `/api/workflows/${wfId}/versions`
      );
      setVersionsList(res.versions);
    } catch (err) {
      setVersionsError(err instanceof Error ? err.message : 'Unable to load version history.');
    } finally {
      setVersionsLoading(false);
    }
  };

  const handleRestoreVersion = async (version: number) => {
    if (!versionsModalWorkflow || restoringVersion !== null) return;
    const wfId = versionsModalWorkflow.id;
    setRestoringVersion(version);
    setVersionsError(null);
    try {
      const res = await apiFetch<{ workflow: WorkflowItem; restoredFromVersion: number }>(
        `/api/workflows/${wfId}/versions/${version}/restore`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      toast.success(`Restored version v${version} safely.`);
      await loadWorkflows();
      if (showBuilder && editingId === wfId) {
        editWorkflow(res.workflow, false, { mode: editorMode });
      }
      setVersionsModalWorkflow(null);
    } catch (err) {
      setVersionsError(err instanceof Error ? err.message : 'Unable to restore version.');
    } finally {
      setRestoringVersion(null);
    }
  };

  const exportDraftAsFile = (draft: WorkflowDraftState) => {
    const bundle = exportWorkflowBundle(draft);
    const json = JSON.stringify(bundle, null, 2);
    const slug =
      draft.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'workflow';
    try {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `actionbridge-${slug}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`Exported "${bundle.workflow.name}" as JSON.`);
    } catch {
      toast.info('Export ready.');
    }
  };

  const togglePaused = async (wf: WorkflowItem) => {
    setError(null);
    try {
      await apiFetch(`/api/workflows/${wf.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ paused: !wf.paused }),
      });
      toast.info(wf.paused ? `Resumed "${wf.name}".` : `Paused "${wf.name}".`);
      await loadWorkflows();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to update workflow.';
      setError(msg);
      toast.error(msg);
    }
  };

  const decideRunApproval = async (
    workflowId: string,
    runId: string,
    stepId: string,
    decision: 'approve' | 'deny'
  ) => {
    if (decidingApproval) return;
    if (
      !(await confirm(
        decision === 'approve'
          ? {
              title: 'Approve and resume?',
              body: 'Approve this exact write once and resume the workflow? An external action may not be reversible.',
              action: 'Approve',
              cancel: 'Go back',
            }
          : {
              title: 'Decline and stop?',
              body: 'Decline this write and stop the remaining workflow? Previously completed actions are not undone.',
              action: 'Decline and stop',
              cancel: 'Go back',
              danger: true,
            }
      ))
    ) {
      return;
    }
    setDecidingApproval(runId);
    try {
      const { run } = await apiFetch<{ run: WorkflowRunItem }>(
        `/api/workflows/${workflowId}/runs/${runId}/approval`,
        { method: 'POST', body: JSON.stringify({ stepId, decision }) }
      );
      toast.info(
        run.status === 'failed'
          ? (run.errorMessage ?? 'Run stopped.')
          : run.status === 'succeeded'
            ? 'Run completed.'
            : 'Approval recorded. Follow execution history.'
      );
      await loadRuns(workflowId, true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not record workflow approval.');
    } finally {
      setDecidingApproval(null);
    }
  };

  const reconcileRun = async (workflowId: string, runId: string) => {
    setReconcilingId(runId);
    try {
      await apiFetch(`/api/workflows/${workflowId}/runs/${runId}/reconcile`, {
        method: 'POST',
        body: JSON.stringify({
          note: reviewNotes[runId],
          confirmReviewed: reviewConfirmed[runId] === true,
        }),
      });
      toast.success('Review recorded. No actions were replayed.');
      await loadRuns(workflowId);
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : 'Unable to record reconciliation.');
    } finally {
      setReconcilingId(null);
    }
  };

  const recoverRun = async (
    wf: WorkflowItem,
    run: WorkflowRunItem,
    mode: 'retry_failed_steps' | 'rerun_from_scratch'
  ) => {
    if (recoveringId) return;
    const needsConfirm =
      mode === 'rerun_from_scratch' && Boolean(run.recovery?.requiresWriteConfirmation);
    if (
      needsConfirm &&
      !(await confirm({
        title: `Re-run "${wf.name}" from start?`,
        body: 'This automation includes authorized write steps. Re-running from the start can repeat earlier external actions.',
        action: 'Re-run from start',
        cancel: 'Go back',
        danger: true,
      }))
    ) {
      return;
    }
    setRecoveringId(run.id);
    try {
      const res = await apiFetch<{ run: WorkflowRunItem; resumed: boolean }>(
        `/api/workflows/${wf.id}/runs/${run.id}/recover`,
        {
          method: 'POST',
          body: JSON.stringify({
            mode,
            ...(needsConfirm ? { confirmRerunWithWrites: true } : {}),
          }),
        }
      );
      if (res.run.status === 'succeeded') {
        toast.success(
          res.resumed
            ? 'Recovered from failed step without repeating completed steps.'
            : 'Re-run completed.'
        );
      } else if (res.run.status === 'failed') {
        toast.error(res.run.errorMessage ?? 'Recovery run failed.');
      } else {
        toast.info('Recovery run queued. Follow execution history.');
      }
      await loadRuns(wf.id, true);
      await loadWorkflows();
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : 'Unable to recover workflow run.');
    } finally {
      setRecoveringId(null);
    }
  };

  const openedFromHistory = useRef(false);
  useEffect(() => {
    const queryParams = new URLSearchParams(window.location.search);
    const workflow = queryParams.get('workflow');
    const run = queryParams.get('run');
    if (
      openedFromHistory.current ||
      !workflow ||
      !run ||
      !/^[0-9a-f-]{36}$/i.test(run) ||
      !workflows.some((w) => w.id === workflow)
    ) {
      return;
    }
    openedFromHistory.current = true;
    void loadRuns(workflow, true, false, undefined, run).then(() =>
      requestAnimationFrame(() => document.getElementById('run-' + run)?.scrollIntoView({ block: 'center' }))
    );
  }, [workflows, loadRuns]);

  const activeHistoryKey = Object.entries(runsByWorkflow)
    .filter(([id, runs]) => {
      const openOrOverlaid = openRuns[id] || (showBuilder && editingId === id);
      return (
        openOrOverlaid &&
        runs.some((run) => ['queued', 'running', 'retrying'].includes(run.status))
      );
    })
    .map(([id]) => id)
    .sort()
    .join(',');

  useEffect(() => {
    if (!activeHistoryKey) return;
    const workflowIds = activeHistoryKey.split(',');
    let attempts = 0;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      for (const id of workflowIds) void loadRuns(id, false, true);
      if (++attempts >= 20) window.clearInterval(timer);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [activeHistoryKey, loadRuns]);

  const toggleRuns = async (workflowId: string) => {
    const currentlyOpen = Boolean(openRuns[workflowId]);
    if (currentlyOpen) {
      setOpenRuns((prev) => ({ ...prev, [workflowId]: false }));
      return;
    }
    await loadRuns(workflowId, true);
  };

  const runNow = async (
    wf: WorkflowItem,
    payload: Record<string, unknown> = { note: 'Manual run from ActionBridge UI' }
  ) => {
    if (runningId) return;
    if (
      wf.steps.some(
        (step) => step && typeof step === 'object' && (step as Record<string, unknown>).allowAutomatedWrite === true
      ) &&
      !(await confirm({
        title: `Run "${wf.name}"?`,
        body: 'Run this workflow with authorized provider writes? This may change external resources.',
        action: 'Run',
        cancel: 'Go back',
      }))
    ) {
      return;
    }
    setRunPayloadId(null);
    setError(null);
    setMessage(null);
    setRunningId(wf.id);
    try {
      const res = await apiFetch<{ run: { id: string; status: string } }>(
        `/api/workflows/${wf.id}/run`,
        {
          method: 'POST',
          body: JSON.stringify({ payload }),
        }
      );
      setMessage(`Workflow run ${res.run.id.slice(0, 8)} · ${res.run.status}`);
      if (res.run.status === 'succeeded') toast.success('Run completed.');
      else if (res.run.status === 'failed') toast.error('Run failed. Review the execution history.');
      else toast.info('Run accepted. Open execution history to follow its progress.');
      await loadRuns(wf.id, true);
      await loadWorkflows();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Workflow run failed.';
      setError(msg);
      toast.error(msg);
    } finally {
      setRunningId(null);
    }
  };

  const runCustom = (wf: WorkflowItem) => {
    try {
      const payload: unknown = JSON.parse(manualPayload);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('Expected object');
      }
      void runNow(wf, payload as Record<string, unknown>);
    } catch {
      toast.error('Provide a valid JSON object as the run payload.');
    }
  };

  const deleteWorkflow = async (id: string, wfName: string) => {
    if (
      !(await confirm({
        title: `Delete "${wfName}"?`,
        body: `Delete "${wfName}" and its execution history? This cannot be undone.`,
        action: 'Delete',
        cancel: 'Keep it',
        danger: true,
      }))
    ) {
      return;
    }
    setError(null);
    try {
      await apiFetch(`/api/workflows/${id}`, { method: 'DELETE' });
      clearAutosavedDraft(id);
      toast.success(`Deleted "${wfName}".`);
      await loadWorkflows();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Failed to delete workflow.';
      setError(msg);
      toast.error(msg);
    }
  };

  const workflowStatus = (wf: WorkflowItem) =>
    !wf.enabled ? 'disabled' : wf.paused ? 'paused' : 'active';
  const counts = {
    all: workflows.length,
    active: workflows.filter((wf) => workflowStatus(wf) === 'active').length,
    paused: workflows.filter((wf) => workflowStatus(wf) === 'paused').length,
    disabled: workflows.filter((wf) => workflowStatus(wf) === 'disabled').length,
  };
  const normalizedQuery = query.trim().toLowerCase();
  const visibleWorkflows = workflows.filter(
    (wf) =>
      (statusFilter === 'all' || workflowStatus(wf) === statusFilter) &&
      (!normalizedQuery ||
        [wf.name, wf.description, describeTrigger(wf.triggerType, wf.triggerConfig), describeSteps(wf.steps)].some(
          (value) => value.toLowerCase().includes(normalizedQuery)
        ))
  );
  const refreshList = async () => {
    if (listRefreshing) return;
    setListRefreshing(true);
    setError(null);
    try {
      await loadWorkflows();
    } catch (err) {
      setListLoadFailed(true);
      setError(err instanceof Error ? err.message : 'Unable to refresh workflows.');
    } finally {
      setListRefreshing(false);
    }
  };

  const patchTrigger = (patch: Record<string, unknown>) => {
    if (!scheduleConfig) return;
    const next: Record<string, unknown> = { ...scheduleConfig, ...patch };
    for (const key of Object.keys(next)) if (next[key] === '') delete next[key];
    setTriggerConfigJson(JSON.stringify(next, null, 2));
    setDraftChanged(true);
  };

  const chooseTrigger = (value: TriggerType) => {
    setTriggerType(value);
    setSamplePayload(JSON.stringify(sampleFor(value), null, 2));
    // A schedule with no time would be saved and then never run.
    if (value === 'schedule' && scheduleConfig && typeof scheduleConfig.cron !== 'string') {
      setTriggerConfigJson(JSON.stringify({ ...scheduleConfig, cron: writeSchedule('daily') }, null, 2));
    }
  };

  const cron = typeof scheduleConfig?.cron === 'string' ? scheduleConfig.cron : '';
  const schedule = cronCustom ? { kind: 'custom' as const } : readSchedule(cron);
  const scheduleTime = 'time' in schedule ? schedule.time : '09:00';
  const scheduleDay = 'day' in schedule ? schedule.day : 1;
  let sample: Record<string, unknown> | null = null;
  try {
    const value: unknown = JSON.parse(samplePayload);
    if (value && typeof value === 'object' && !Array.isArray(value)) sample = value as Record<string, unknown>;
  } catch {
    /* The raw box keeps what was typed until it parses again. */
  }

  // Client validation report & per-step badge summary
  const parsedDraftSteps = useMemo(() => safeParseSteps(stepsJson), [stepsJson]);
  const validationReport = useMemo(() => {
    if (serverValidation) return serverValidation;
    return validateWorkflowDraft(
      {
        name,
        triggerType,
        triggerConfig: scheduleConfig,
        steps: parsedDraftSteps,
      },
      toolsCatalog
    );
  }, [serverValidation, name, triggerType, scheduleConfig, parsedDraftSteps, toolsCatalog]);

  const validationByStep = useMemo(() => {
    const map: Record<string, { errors: number; warnings: number }> = {};
    for (const err of validationReport.errors) {
      if (!err.stepId) continue;
      map[err.stepId] = {
        errors: (map[err.stepId]?.errors ?? 0) + 1,
        warnings: map[err.stepId]?.warnings ?? 0,
      };
    }
    for (const warn of validationReport.warnings) {
      if (!warn.stepId) continue;
      map[warn.stepId] = {
        errors: map[warn.stepId]?.errors ?? 0,
        warnings: (map[warn.stepId]?.warnings ?? 0) + 1,
      };
    }
    return map;
  }, [validationReport]);

  const editingRuns = useMemo(
    () => (editingId ? (runsByWorkflow[editingId] ?? []) : []),
    [editingId, runsByWorkflow]
  );

  const activeExecutionStates = useMemo<Record<string, NodeExecutionState> | undefined>(() => {
    if (executionOverlay === 'preview' && preview) {
      return mapPreviewToExecutionStates(preview);
    }
    if (executionOverlay !== 'none' && executionOverlay !== 'preview') {
      const targetRun = editingRuns.find((r) => r.id === executionOverlay);
      if (targetRun) return mapRunToExecutionStates(targetRun.steps);
    }
    return undefined;
  }, [executionOverlay, preview, editingRuns]);

  const builder = (
    <form
      onSubmit={createWorkflow}
      onChangeCapture={(event) => {
        if (!(event.target instanceof HTMLElement) || !event.target.closest('[data-testing]')) {
          setDraftChanged(true);
        }
      }}
      className="ws-stack"
    >
      <div className="ws-between">
        <div>
          <h2>{editingId ? 'Edit automation' : 'New automation'}</h2>
          <p className="ws-muted ws-small">
            {autosaveStatus ? `${autosaveStatus} · Nothing saves to server until you click Save` : 'Nothing changes until you save.'}
          </p>
        </div>
        <div className="ws-row">
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            disabled={!historyStack.canUndo}
            onClick={handleUndo}
            aria-label="Undo workflow edit"
          >
            <Undo2 size={14} aria-hidden="true" /> Undo
          </button>
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            disabled={!historyStack.canRedo}
            onClick={handleRedo}
            aria-label="Redo workflow edit"
          >
            <Redo2 size={14} aria-hidden="true" /> Redo
          </button>
          {editingId && (
            <button
              type="button"
              className="ws-btn ws-btn-sm"
              onClick={() => void openVersionsModal(editingId, name || 'Workflow')}
            >
              <History size={14} aria-hidden="true" /> Versions
            </button>
          )}
          {editingId && (
            <button
              type="button"
              className="ws-btn ws-btn-sm"
              disabled={duplicatingId !== null}
              onClick={() => void duplicateWorkflowServer(editingId, name || 'Workflow', true)}
            >
              <Copy size={14} aria-hidden="true" /> Duplicate
            </button>
          )}
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            onClick={() =>
              exportDraftAsFile({
                name,
                description,
                triggerType,
                triggerConfig: scheduleConfig ?? {},
                steps: parsedDraftSteps ?? [],
                retryPolicy,
              })
            }
          >
            <Download size={14} aria-hidden="true" /> Export JSON
          </button>
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            onClick={() => setShowImportModal(true)}
          >
            <Upload size={14} aria-hidden="true" /> Import JSON
          </button>
          <button type="button" className="ws-btn" onClick={() => void closeBuilder()}>
            Cancel
          </button>
          <button type="submit" className="ws-btn ws-btn-pri" disabled={saving}>
            {saving ? 'Saving...' : 'Save automation'}
          </button>
        </div>
      </div>

      {pendingAutosave && (
        <div role="status" className="ws-notice ws-between" data-tone="wait">
          <div className="min-w-0">
            <strong>Unsaved local draft found</strong>
            <p className="ws-small">
              Saved locally at {new Date(pendingAutosave.savedAt).toLocaleString()} ({pendingAutosave.draft.name || 'Untitled'}).
            </p>
          </div>
          <div className="ws-row shrink-0">
            <button
              type="button"
              className="ws-btn ws-btn-sm ws-btn-pri"
              onClick={() => loadDraftIntoBuilder(pendingAutosave.draft, { markChanged: true, mode: editorMode })}
            >
              Restore autosaved draft
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-sm"
              onClick={() => {
                clearAutosavedDraft(editingId);
                setPendingAutosave(null);
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="ws-notice" data-tone="deny">
          {error}
        </div>
      )}

      <div className="ws-two !gap-3">
        <label className="ws-field" htmlFor="workflow-name">
          Automation name
          <input
            className="ws-input"
            type="text"
            required
            id="workflow-name"
            placeholder="Tell the team about new issues"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="ws-field">
          Description (optional)
          <input
            className="ws-input"
            type="text"
            placeholder="What it is for"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
      </div>

      <div className="ws-builder">
        <div className="ws-stack">
          <section className="ws-card ws-pad ws-stack" aria-label="Trigger">
            <div>
              <span className="ws-when">When</span>
            </div>
            <label className="ws-field" htmlFor="workflow-trigger-type">
              This happens
              <select
                className="ws-input"
                id="workflow-trigger-type"
                value={triggerType}
                onChange={(e) => chooseTrigger(e.target.value as TriggerType)}
              >
                {TRIGGER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {!scheduleConfig && (
              <p className="ws-notice" data-tone="deny">
                Correct the trigger JSON under Advanced to change these settings.
              </p>
            )}

            {triggerType === 'schedule' && (
              <>
                <div className="ws-two !gap-3">
                  <label className="ws-field">
                    How often
                    <select
                      className="ws-input"
                      value={schedule.kind}
                      disabled={!scheduleConfig}
                      onChange={(event) => {
                        const kind = event.target.value as 'hourly' | 'daily' | 'weekly' | 'custom';
                        setCronCustom(kind === 'custom');
                        if (kind !== 'custom') patchTrigger({ cron: writeSchedule(kind, scheduleTime, scheduleDay) });
                      }}
                    >
                      <option value="hourly">Every hour</option>
                      <option value="daily">Every day</option>
                      <option value="weekly">Every week</option>
                      <option value="custom">Custom (cron)</option>
                    </select>
                  </label>
                  {(schedule.kind === 'daily' || schedule.kind === 'weekly') && (
                    <label className="ws-field">
                      At (UTC)
                      <input
                        className="ws-input"
                        type="time"
                        value={scheduleTime}
                        disabled={!scheduleConfig}
                        onChange={(event) => {
                          if (event.target.value) {
                            patchTrigger({ cron: writeSchedule(schedule.kind, event.target.value, scheduleDay) });
                          }
                        }}
                      />
                    </label>
                  )}
                  {schedule.kind === 'weekly' && (
                    <label className="ws-field">
                      On
                      <select
                        className="ws-input"
                        value={scheduleDay}
                        disabled={!scheduleConfig}
                        onChange={(event) =>
                          patchTrigger({
                            cron: writeSchedule('weekly', scheduleTime, Number(event.target.value)),
                          })
                        }
                      >
                        {WEEKDAYS.map((day, index) => (
                          <option key={day} value={index}>
                            {day}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {schedule.kind === 'custom' && (
                    <label className="ws-field">
                      Cron expression (UTC)
                      <input
                        className="ws-input ws-mono"
                        type="text"
                        value={cron}
                        disabled={!scheduleConfig}
                        placeholder="*/15 * * * *"
                        onChange={(event) => patchTrigger({ cron: event.target.value })}
                      />
                    </label>
                  )}
                </div>
                <label className="ws-field" htmlFor="missed-schedule-policy">
                  If a run is missed
                  <select
                    className="ws-input"
                    id="missed-schedule-policy"
                    value={String(scheduleConfig?.missedPolicy ?? 'skip')}
                    disabled={!scheduleConfig}
                    onChange={(event) => patchTrigger({ missedPolicy: event.target.value })}
                  >
                    <option value="skip">Skip it (default)</option>
                    <option value="run_latest">Run the latest missed one</option>
                    <option value="catch_up">Catch up, up to 10 recent ones</option>
                  </select>
                </label>
                <p className="ws-small ws-muted">
                  Times are UTC. Recovery is limited to the previous 24 hours and can run late after the server sleeps. Opt in only if a delayed run is acceptable, including any authorized writes. Paused or disabled schedules do not backfill.
                </p>
              </>
            )}

            {triggerType === 'webhook_incoming' && (
              <p className="ws-small ws-muted">
                Save the automation, then create its address from the list. The JSON your app sends becomes the trigger data: a field named "status" is {'{{trigger.status}}'}.
              </p>
            )}

            {triggerType === 'webhook_github' && (
              <div>
                <label className="ws-field" htmlFor="github-source-mode">
                  GitHub source
                  <select
                    className="ws-input"
                    id="github-source-mode"
                    aria-label="GitHub source"
                    value={String(scheduleConfig?.sourceMode ?? 'operator')}
                    disabled={!scheduleConfig}
                    onChange={(event) =>
                      patchTrigger({
                        sourceMode: event.target.value,
                        ...(event.target.value === 'registered' ? { event: 'issues' } : {}),
                      })
                    }
                  >
                    <option value="operator">Operator-managed GitHub webhook</option>
                    <option value="registered">Registered GitHub Issues webhook</option>
                  </select>
                </label>
                <p className="ws-small ws-muted mt-1">
                  Registered sources need GitHub administrator access. Save first, then use Manage webhook to create the signing secret.
                </p>
              </div>
            )}

            {(triggerType === 'webhook_github' || triggerType === 'webhook_slack') && (
              <>
                {(triggerType === 'webhook_github'
                  ? [{ key: 'repositoryId', label: 'Only this repository (GitHub ID, optional)', placeholder: '123456789' }]
                  : [
                      { key: 'teamId', label: 'Slack workspace ID', placeholder: 'T12345678' },
                      { key: 'channelId', label: 'Only this channel (ID, optional)', placeholder: 'C12345678' },
                    ]
                ).map((field) => (
                  <label key={field.key} className="ws-field" htmlFor={'workflow-source-' + field.key}>
                    {field.label}
                    <input
                      className="ws-input"
                      id={'workflow-source-' + field.key}
                      value={String(scheduleConfig?.[field.key] ?? '')}
                      disabled={!scheduleConfig}
                      placeholder={field.placeholder}
                      onChange={(event) => patchTrigger({ [field.key]: event.target.value.trim() })}
                    />
                  </label>
                ))}
                <p className="ws-small ws-muted">
                  Blank IDs match the registered repository or, in operator mode, sources assigned to your account. Filters do not authorize new sources.
                </p>
              </>
            )}
          </section>
          <div className="ws-flow-link" aria-hidden="true" />
          <WorkflowStepEditor
            value={stepsJson}
            onChange={(value) => {
              setStepsJson(value);
              setDraftChanged(true);
            }}
            trigger={TRIGGER_OPTIONS.find((option) => option.value === triggerType)?.short ?? triggerType}
            triggerType={triggerType}
            modeOverride={editorMode}
            onModeChange={setEditorMode}
            selectedIndexOverride={selectedStepIndex}
            onSelectedIndexChange={setSelectedStepIndex}
            executionStates={activeExecutionStates}
            validationByStep={validationByStep}
            onTestStep={testSingleStep}
            testingStepId={testingStepId}
            stepTestResults={stepTestResults}
            onToolsLoaded={setToolsCatalog}
          />
        </div>

        <div className="ws-stack">
          <section className="ws-card ws-pad ws-stack" aria-label="Workflow validation" data-testing>
            <div className="ws-between">
              <div className="flex items-center gap-2">
                {validationReport.errors.length === 0 ? (
                  <CheckCircle2 size={17} className="text-[var(--ab-ok)]" aria-hidden="true" />
                ) : (
                  <ShieldAlert size={17} className="text-[var(--ab-deny)]" aria-hidden="true" />
                )}
                <h3>Validation</h3>
              </div>
              <button
                type="button"
                className="ws-btn ws-btn-sm"
                disabled={validatingServer}
                onClick={() => void runServerValidation()}
              >
                {validatingServer ? 'Checking…' : 'Verify on server'}
              </button>
            </div>
            {validationReport.errors.length === 0 && validationReport.warnings.length === 0 ? (
              <p className="ws-small ws-muted">
                All step schemas, references, and write safety modes check out.
              </p>
            ) : (
              <ul className="ws-validation-list">
                {[...validationReport.errors, ...validationReport.warnings].map((issue, idx) => (
                  <li key={`${issue.code}-${idx}`} data-severity={issue.severity}>
                    <div className="ws-between !gap-2">
                      <Tag tone={issue.severity === 'error' ? 'deny' : 'wait'}>
                        {issue.severity === 'error' ? 'Error' : 'Check'}
                      </Tag>
                      {typeof issue.stepIndex === 'number' && (
                        <button
                          type="button"
                          className="ws-link ws-small"
                          onClick={() => {
                            setSelectedStepIndex(issue.stepIndex!);
                            if (editorMode === 'json') setEditorMode('canvas');
                          }}
                        >
                          Jump to step {issue.stepIndex + 1}
                        </button>
                      )}
                    </div>
                    <p className="ws-small mt-1">{issue.message}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="ws-card ws-pad ws-stack" aria-label="Workflow preview" data-testing>
            <div>
              <h3>Try it without sending</h3>
              <p className="ws-small ws-muted">
                Runs your steps on made-up data. Nothing leaves ActionBridge, and it stops before any write.
              </p>
            </div>
            {editingId && editingRuns.length > 0 && (
              <label className="ws-field">
                Execution overlay on canvas
                <select
                  aria-label="Execution overlay"
                  className="ws-input ws-small"
                  value={executionOverlay}
                  onChange={(event) => setExecutionOverlay(event.target.value)}
                >
                  <option value="none">None</option>
                  {preview && <option value="preview">Dry-run test preview</option>}
                  {editingRuns.slice(0, 8).map((r) => (
                    <option key={r.id} value={r.id}>
                      Run {r.id.slice(0, 8)} · {r.status.replaceAll('_', ' ')} ({ago(r.createdAt)})
                    </option>
                  ))}
                </select>
              </label>
            )}
            {variablesFor(triggerType).map((variable) => (
              <label key={variable.path} className="ws-field">
                Sample: {variable.label.toLowerCase()}
                <input
                  className="ws-input"
                  disabled={!sample}
                  value={sample ? readPath(sample, variable.path) : ''}
                  onChange={(event) => {
                    if (sample) {
                      setSamplePayload(
                        JSON.stringify(
                          writePath(
                            sample,
                            variable.path,
                            typeof variable.sample === 'number' &&
                              event.target.value !== '' &&
                              Number.isFinite(Number(event.target.value))
                              ? Number(event.target.value)
                              : event.target.value
                          ),
                          null,
                          2
                        )
                      );
                    }
                  }}
                />
              </label>
            ))}
            <details className="ws-small">
              <summary className="font-semibold">Sample data as JSON</summary>
              <label className="ws-field mt-2">
                Sample trigger payload
                <textarea
                  className="ws-input ws-mono"
                  rows={6}
                  id="workflow-preview-payload"
                  value={samplePayload}
                  onChange={(event) => setSamplePayload(event.target.value)}
                />
              </label>
              <label className="ws-field mt-2">
                Sample read results, keyed by read step ID
                <textarea
                  className="ws-input ws-mono"
                  rows={5}
                  value={fixtures}
                  onChange={(e) => setFixtures(e.target.value)}
                />
              </label>
            </details>
            <button
              type="button"
              className="ws-btn"
              disabled={previewBusy}
              onClick={() => void previewWorkflow()}
            >
              {previewBusy ? 'Testing…' : 'Test steps'}
            </button>
            {previewError && (
              <p role="alert" className="ws-notice" data-tone="deny">
                {previewError}
              </p>
            )}
            {preview && (
              <div className="ws-stack !gap-2" aria-live="polite">
                <p className="ws-small font-semibold">Test results. Nothing was sent.</p>
                {preview.map((step) => (
                  <div key={step.id} className="rounded-[10px] border border-[var(--ab-border)] p-3">
                    <div className="ws-between ws-small">
                      <strong>{step.name}</strong>
                      <Tag>{step.status.replaceAll('_', ' ')}</Tag>
                    </div>
                    {step.detail !== undefined && (
                      <pre className="ws-code mt-2">{JSON.stringify(step.detail, null, 2)}</pre>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <details className="ws-card ws-pad">
            <summary className="font-semibold">Advanced</summary>
            <div className="ws-stack mt-3">
              <fieldset className="ws-stack !gap-3">
                <legend className="ws-small font-semibold mb-2">If a step fails</legend>
                <label className="ws-field">
                  Maximum attempts
                  <input
                    className="ws-input"
                    type="number"
                    min={1}
                    max={10}
                    required
                    value={retryPolicy.maxAttempts}
                    onChange={(e) =>
                      setRetryPolicy({ ...retryPolicy, maxAttempts: Number(e.target.value) })
                    }
                  />
                </label>
                <label className="ws-field">
                  Wait between tries (milliseconds)
                  <input
                    className="ws-input"
                    type="number"
                    min={10}
                    max={60000}
                    required
                    value={retryPolicy.backoffMs}
                    onChange={(e) =>
                      setRetryPolicy({ ...retryPolicy, backoffMs: Number(e.target.value) })
                    }
                  />
                </label>
                <label className="ws-field">
                  How the wait grows
                  <select
                    className="ws-input"
                    value={retryPolicy.backoffType}
                    onChange={(e) =>
                      setRetryPolicy({ ...retryPolicy, backoffType: e.target.value })
                    }
                  >
                    <option value="exponential">Longer each time</option>
                    <option value="fixed">Always the same</option>
                  </select>
                </label>
              </fieldset>
              <label className="ws-field">
                Trigger settings (JSON)
                <textarea
                  className="ws-input ws-mono"
                  rows={6}
                  value={triggerConfigJson}
                  onChange={(e) => setTriggerConfigJson(e.target.value)}
                />
              </label>
            </div>
          </details>
        </div>
      </div>
    </form>
  );

  const history = (wf: WorkflowItem) => {
    const runs = runsByWorkflow[wf.id];
    return (
      <div className="ws-stack w-full !gap-3 border-t border-[var(--ab-border)] pt-3">
        <div className="ws-between">
          <div>
            <h4 className="font-semibold">Execution history</h4>
            {activeHistoryKey.split(',').includes(wf.id) && (
              <p className="ws-small ws-muted">
                Active runs refresh for up to one minute while this history is open.
              </p>
            )}
          </div>
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            disabled={historyLoading[wf.id]}
            onClick={() => void loadRuns(wf.id, false)}
          >
            Refresh runs
          </button>
        </div>
        {cursors[wf.id] && (
          <button
            type="button"
            className="ws-btn ws-btn-sm justify-self-start"
            disabled={historyLoading[wf.id]}
            onClick={() => void loadRuns(wf.id, false, false, cursors[wf.id]!)}
          >
            Load older runs
          </button>
        )}
        {historyErrors[wf.id] && (
          <p role="alert" className="ws-notice" data-tone="deny">
            {historyErrors[wf.id]}
            {runs ? ' Showing the last loaded history.' : ' Use Refresh runs to retry.'}
          </p>
        )}
        {historyLoading[wf.id] && (
          <p role="status" className="ws-small ws-muted">
            Loading execution history…
          </p>
        )}
        {runs && runs.length === 0 && !historyErrors[wf.id] && !historyLoading[wf.id] ? (
          <p className="ws-small ws-muted">No runs recorded yet.</p>
        ) : (
          (runs ?? []).map((run) => (
            <div
              key={run.id}
              id={'run-' + run.id}
              className="ws-stack !gap-2 rounded-[10px] border border-[var(--ab-border)] p-3"
            >
              <div className="ws-between">
                <div className="ws-row">
                  <Tag
                    tone={
                      run.status === 'succeeded' ? 'ok' : run.status === 'failed' ? 'deny' : 'wait'
                    }
                  >
                    {run.status.replaceAll('_', ' ')}
                  </Tag>
                  <span className="ws-small">
                    Run {run.id.slice(0, 8)}, attempt {run.attempt}, {run.triggerSource}
                  </span>
                  {lateRun(run.triggerPayload?.scheduledAt, run.startedAt) && (
                    <Tag tone="wait">
                      ran {lateRun(run.triggerPayload?.scheduledAt, run.startedAt)} late
                    </Tag>
                  )}
                </div>
                <div className="ws-row">
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm"
                    onClick={() =>
                      editWorkflow(wf, false, { mode: 'canvas', runId: run.id })
                    }
                  >
                    Inspect on canvas
                  </button>
                  <span className="ws-small ws-muted">
                    {new Date(run.createdAt).toLocaleString()}
                  </span>
                </div>
              </div>
              {run.errorMessage && (
                <div className="ws-notice" data-tone="deny">
                  {run.errorMessage}
                </div>
              )}
              {run.status === 'failed' && (
                <div className="ws-notice ws-stack !gap-2" data-tone="wait">
                  <p className="font-semibold">Recovery options</p>
                  <p className="ws-small">
                    {run.recovery?.canRetryFailedSteps !== false
                      ? `Retry from the failed step without repeating ${run.recovery?.succeededStepCount ?? 0} already-completed step${(run.recovery?.succeededStepCount ?? 0) === 1 ? '' : 's'}.`
                      : (run.recovery?.reason ?? 'Retry from failed step is unavailable for this run.')}
                  </p>
                  <div className="ws-row">
                    {run.recovery?.canRetryFailedSteps !== false && (
                      <button
                        type="button"
                        className="ws-btn ws-btn-pri ws-btn-sm"
                        disabled={recoveringId !== null}
                        onClick={() => void recoverRun(wf, run, 'retry_failed_steps')}
                      >
                        {recoveringId === run.id ? 'Recovering…' : 'Retry from failed step'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="ws-btn ws-btn-sm"
                      disabled={recoveringId !== null || run.recovery?.canRerunFromScratch === false}
                      onClick={() => void recoverRun(wf, run, 'rerun_from_scratch')}
                    >
                      Re-run from start
                    </button>
                  </div>
                </div>
              )}
              {run.status === 'awaiting_approval' &&
                run.steps
                  .filter((step) => step.status === 'awaiting_approval')
                  .map((step) => (
                    <div key={step.stepId} className="ws-notice ws-stack !gap-2" data-tone="wait">
                      <p className="font-semibold">Approval required · {step.stepId}</p>
                      <p>{step.approvalSummary ?? 'Review the resolved action before resuming.'}</p>
                      <p className="ws-small ws-muted">
                        Expires:{' '}
                        {step.approvalExpiresAt
                          ? new Date(step.approvalExpiresAt).toLocaleString()
                          : 'Unavailable'}
                      </p>
                      <details open>
                        <summary className="ws-small font-semibold">Resolved inputs (redacted)</summary>
                        <pre className="ws-code mt-2">
                          {JSON.stringify(step.inputSnapshot ?? {}, null, 2)}
                        </pre>
                      </details>
                      <p className="ws-small">
                        Approval authorizes this exact write once. Declining stops remaining steps; previously completed actions are not undone.
                      </p>
                      <div className="ws-row">
                        <button
                          type="button"
                          className="ws-btn ws-btn-pri ws-btn-sm"
                          disabled={decidingApproval !== null}
                          onClick={() =>
                            void decideRunApproval(wf.id, run.id, step.stepId, 'approve')
                          }
                        >
                          Approve and resume
                        </button>
                        <button
                          type="button"
                          className="ws-btn ws-btn-bad ws-btn-sm"
                          disabled={decidingApproval !== null}
                          onClick={() =>
                            void decideRunApproval(wf.id, run.id, step.stepId, 'deny')
                          }
                        >
                          Decline and stop
                        </button>
                      </div>
                    </div>
                  ))}
              {run.status === 'needs_review' && (
                <div className="ws-notice ws-stack !gap-2" data-tone="wait">
                  <p className="font-semibold">External effects need review</p>
                  <p className="ws-small">
                    Inspect the connected app and activity log. An interrupted action may already have executed. Recording this review does not replay or undo anything.
                  </p>
                  <label className="ws-field" htmlFor={`review-${run.id}`}>
                    What did you find?
                    <textarea
                      className="ws-input"
                      id={`review-${run.id}`}
                      rows={3}
                      maxLength={2000}
                      value={reviewNotes[run.id] ?? ''}
                      onChange={(event) =>
                        setReviewNotes((prev) => ({ ...prev, [run.id]: event.target.value }))
                      }
                    />
                  </label>
                  <label className="ws-check">
                    <input
                      type="checkbox"
                      checked={reviewConfirmed[run.id] ?? false}
                      onChange={(event) =>
                        setReviewConfirmed((prev) => ({
                          ...prev,
                          [run.id]: event.target.checked,
                        }))
                      }
                    />
                    I reviewed the external effects and understand this does not rerun the workflow.
                  </label>
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm justify-self-start"
                    disabled={
                      reconcilingId !== null ||
                      !reviewConfirmed[run.id] ||
                      (reviewNotes[run.id]?.trim().length ?? 0) < 10
                    }
                    onClick={() => void reconcileRun(wf.id, run.id)}
                  >
                    Record reconciliation
                  </button>
                </div>
              )}
              {run.reconciliationNote && (
                <div className="ws-small">
                  <p className="font-semibold">
                    Recorded review {run.reconciledAt ? new Date(run.reconciledAt).toLocaleString() : ''}
                  </p>
                  <p className="ws-muted ws-break">{run.reconciliationNote}</p>
                </div>
              )}
              <div className="ws-chips">
                {run.steps.map((step) => (
                  <span key={step.stepId} className="ws-chip">
                    <strong>{step.stepId}</strong>
                    {step.status.replaceAll('_', ' ')}
                    {step.durationMs !== null ? `, ${step.durationMs}ms` : ''}
                  </span>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    );
  };

  const row = (wf: WorkflowItem) => {
    const status = workflowStatus(wf);
    const isRunsOpen = Boolean(openRuns[wf.id]);
    const blocked = runningId !== null || wf.paused || !wf.enabled;
    return (
      <article key={wf.id}>
        <div className="ws-grow min-w-[240px]">
          <h3>{wf.name}</h3>
          <p className="ws-small">
            {describeTrigger(wf.triggerType, wf.triggerConfig)}: {describeSteps(wf.steps)}
          </p>
          {wf.triggerType === 'schedule' && wf.enabled && !wf.paused && overdueBy(wf.nextRunAt) && (
            <p className="ws-small ws-notice" data-tone="wait">
              A run is {overdueBy(wf.nextRunAt)} overdue. The server was asleep or its worker is not running.
            </p>
          )}
          {wf.description && <p className="ws-small ws-muted ws-break">{wf.description}</p>}
          <p className="ws-small ws-muted flex flex-wrap gap-x-3">
            <span>
              {wf.steps.length} step{wf.steps.length === 1 ? '' : 's'}
            </span>
            <span>
              Retries: {wf.retryPolicy.maxAttempts}x {wf.retryPolicy.backoffType}
            </span>
            <span>{wf.lastRunAt ? `Last run ${ago(wf.lastRunAt)}` : 'Never run'}</span>
          </p>
        </div>
        <Tag tone={status === 'active' ? 'ok' : status === 'paused' ? 'wait' : undefined}>
          {status === 'active' ? 'Active' : status === 'paused' ? 'Paused' : 'Disabled'}
        </Tag>
        <div className="ws-row">
          <button
            type="button"
            className="ws-btn ws-btn-sm ws-btn-pri"
            disabled={blocked}
            onClick={() => void runNow(wf)}
          >
            {runningId === wf.id ? 'Running…' : 'Run'}
          </button>
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            onClick={() => editWorkflow(wf)}
            aria-label={'Edit ' + wf.name}
          >
            Edit
          </button>
          <MoreMenu label={`More actions for ${wf.name}`}>
            <button
              type="button"
              className="ws-btn ws-btn-sm"
              aria-expanded={isRunsOpen}
              onClick={() => void toggleRuns(wf.id)}
            >
              History
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-sm"
              disabled={blocked}
              onClick={() => {
                setManualPayload(
                  JSON.stringify(
                    wf.triggerType === 'manual'
                      ? { note: 'Manual run from ActionBridge UI' }
                      : sampleFor(wf.triggerType)
                  )
                );
                setRunPayloadId(runPayloadId === wf.id ? null : wf.id);
              }}
            >
              Run with custom data
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-sm"
              disabled={duplicatingId !== null}
              onClick={() => void duplicateWorkflowServer(wf.id, wf.name, false)}
              aria-label={'Duplicate ' + wf.name}
            >
              Duplicate
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-sm"
              onClick={() => void openVersionsModal(wf.id, wf.name)}
              aria-label={'Versions for ' + wf.name}
            >
              Versions
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-sm"
              onClick={() =>
                exportDraftAsFile({
                  name: wf.name,
                  description: wf.description,
                  triggerType: wf.triggerType,
                  triggerConfig: wf.triggerConfig,
                  steps: wf.steps as Array<Record<string, unknown>>,
                  retryPolicy: wf.retryPolicy,
                })
              }
              aria-label={'Export ' + wf.name}
            >
              Export JSON
            </button>
            <button type="button" className="ws-btn ws-btn-sm" onClick={() => togglePaused(wf)}>
              {wf.paused ? 'Resume' : 'Pause'}
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-sm ws-btn-bad"
              onClick={() => void deleteWorkflow(wf.id, wf.name)}
              aria-label={`Delete ${wf.name}`}
            >
              Delete
            </button>
          </MoreMenu>
        </div>

        {runPayloadId === wf.id && (
          <section
            aria-label="Manual run payload"
            className="ws-stack w-full !gap-2 border-t border-[var(--ab-border)] pt-3"
          >
            <label className="ws-field">
              Trigger payload
              <textarea
                className="ws-input ws-mono"
                aria-label="Trigger payload"
                rows={4}
                value={manualPayload}
                onChange={(e) => setManualPayload(e.target.value)}
              />
            </label>
            <p className="ws-small ws-muted">
              This is a real run, not a test. The JSON above becomes the trigger data.
            </p>
            <div className="ws-row">
              <button
                type="button"
                className="ws-btn ws-btn-pri ws-btn-sm"
                onClick={() => runCustom(wf)}
                disabled={runningId !== null}
              >
                Run with this data
              </button>
              <button type="button" className="ws-btn ws-btn-sm" onClick={() => setRunPayloadId(null)}>
                Close
              </button>
            </div>
          </section>
        )}
        {wf.triggerType === 'webhook_incoming' && (
          <IncomingWebhookSetup
            workflowId={wf.id}
            createdAt={
              typeof wf.triggerConfig.hookCreatedAt === 'string'
                ? wf.triggerConfig.hookCreatedAt
                : null
            }
            onChanged={() => void loadWorkflows().catch(() => setListLoadFailed(true))}
          />
        )}
        {wf.triggerType === 'webhook_github' && (
          <GitHubWebhookSetup
            workflowId={wf.id}
            registeredMode={wf.triggerConfig.sourceMode === 'registered'}
          />
        )}
        {isRunsOpen && history(wf)}
      </article>
    );
  };

  const starters = (
    <WorkflowTemplateLibrary templates={templates} onUseTemplate={loadTemplateIntoBuilder} />
  );

  return (
    <div className="ws-page">
      <PageHeader title="Automations" intro="When something happens, do something.">
        {!showBuilder && (
          <>
            <button
              type="button"
              className="ws-btn"
              onClick={() => setShowImportModal(true)}
            >
              <Upload size={14} aria-hidden="true" /> Import JSON
            </button>
            <button type="button" className="ws-btn ws-btn-pri" onClick={openNewWorkflow}>
              New automation
            </button>
          </>
        )}
      </PageHeader>

      {showBuilder ? (
        builder
      ) : (
        <>
          {message && (
            <div role="status" className="ws-notice" data-tone="ok">
              {message}
            </div>
          )}
          {error && (
            <div role="alert" className="ws-notice" data-tone="deny">
              {error}
            </div>
          )}
          {templateLoadFailed && (
            <p role="status" className="ws-notice">
              Ready-made automations are unavailable right now.{' '}
              <button
                type="button"
                className="ws-btn ws-btn-sm"
                onClick={() => void loadTemplates()}
              >
                Retry templates
              </button>
            </p>
          )}

          <section aria-label="Your automations" className="ws-card">
            <div className="ws-card-head">
              <div>
                <h2>Your automations</h2>
                <p>
                  {loading
                    ? 'Loading…'
                    : listLoadFailed
                      ? 'List may be out of date'
                      : `${visibleWorkflows.length} of ${counts.all}`}
                </p>
              </div>
              <div className="ws-row">
                <input
                  className="ws-input !w-56 max-w-full"
                  type="search"
                  aria-label="Search automations"
                  placeholder="Search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <div className="ws-seg" role="group" aria-label="Filter automation status">
                  {(['all', 'active', 'paused', 'disabled'] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={statusFilter === value}
                      onClick={() => setStatusFilter(value)}
                    >
                      {value[0]?.toUpperCase() + value.slice(1)}{' '}
                      <span>{loading ? '—' : counts[value]}</span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="ws-btn ws-btn-sm"
                  disabled={loading || listRefreshing}
                  onClick={() => void refreshList()}
                >
                  {listRefreshing ? 'Refreshing…' : 'Refresh'}
                </button>
              </div>
            </div>
            {loading ? (
              <div className="ws-pad">
                <PageSkeleton rows={3} />
              </div>
            ) : listLoadFailed && workflows.length === 0 ? (
              <div className="ws-empty" role="status">
                <p>Your automations could not be loaded. Use Refresh to retry.</p>
              </div>
            ) : workflows.length === 0 ? (
              <div className="ws-empty">
                <h3>No automations yet</h3>
                <p>Start from a ready-made one, or build your own in a few choices.</p>
                <button type="button" className="ws-btn" onClick={openNewWorkflow}>
                  Build an automation
                </button>
              </div>
            ) : visibleWorkflows.length === 0 ? (
              <div className="ws-empty">
                <h3>No matching automations</h3>
                <p>Try a different search or status.</p>
                <button
                  type="button"
                  className="ws-btn"
                  onClick={() => {
                    setQuery('');
                    setStatusFilter('all');
                  }}
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="ws-list">{visibleWorkflows.map(row)}</div>
            )}
          </section>
          {starters}
        </>
      )}

      {versionsModalWorkflow && (
        <WorkflowVersionsModal
          workflowName={versionsModalWorkflow.name}
          versions={versionsList}
          loading={versionsLoading}
          restoringVersion={restoringVersion}
          error={versionsError}
          onClose={() => setVersionsModalWorkflow(null)}
          onLoadDraft={(snapshotItem) => {
            loadDraftIntoBuilder(
              {
                name: snapshotItem.name,
                description: snapshotItem.description,
                triggerType: snapshotItem.triggerType,
                triggerConfig: snapshotItem.triggerConfig,
                steps: resetConsent(snapshotItem.steps) as Array<Record<string, unknown>>,
                retryPolicy: snapshotItem.retryPolicy,
              },
              {
                markChanged: true,
                mode: 'canvas',
                targetEditingId: versionsModalWorkflow.id,
              }
            );
            setVersionsModalWorkflow(null);
            toast.info(`Loaded v${snapshotItem.version} into the editor.`);
          }}
          onRestoreVersion={(ver) => void handleRestoreVersion(ver)}
        />
      )}

      {showImportModal && (
        <WorkflowImportModal
          onClose={() => setShowImportModal(false)}
          onImport={(importedDraft, sanitizedCount) => {
            setShowImportModal(false);
            loadDraftIntoBuilder(importedDraft, {
              markChanged: true,
              mode: 'canvas',
              targetEditingId: null,
            });
            toast.info(
              sanitizedCount > 0
                ? `Imported workflow (${sanitizedCount} automated write step reset to approval).`
                : `Imported "${importedDraft.name}" into the visual builder.`
            );
          }}
        />
      )}
    </div>
  );
}
