'use client';

import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Clock,
  Pause,
  Play,
  Plus,
  Search,
  RefreshCcw,
  Sparkles,
  Trash2,
  Workflow as WorkflowIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { PageSkeleton } from '@/components/Skeleton';
import { GitHubWebhookSetup } from '@/components/GitHubWebhookSetup';
import { WorkflowStepEditor } from '@/components/WorkflowStepEditor';
import { useToast } from '@/components/ToastProvider';
import { ApiClientError, apiFetch } from '@/lib/api';

interface WorkflowTemplate {
  key: string;
  name: string;
  description: string;
  triggerType: 'manual' | 'schedule' | 'webhook_github' | 'webhook_slack';
  triggerConfig: Record<string, unknown>;
  steps: unknown[];
  retryPolicy: { maxAttempts: number; backoffMs: number; backoffType: 'exponential' | 'fixed' };
}

interface WorkflowItem {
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
    attempt: number;
    durationMs: number | null;
    errorMessage: string | null;
    approvalSummary?: string | null;
    approvalExpiresAt?: string | null;
    approvalDecidedAt?: string | null;
    approvalConsumedAt?: string | null;
    inputSnapshot?: Record<string,unknown>;
  }>;
}

interface ParsedStepSummary {
  id: string;
  label: string;
  type: string;
  detail: string | null;
}

function parseStepSummary(raw: unknown, idx: number): ParsedStepSummary {
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id ? obj.id : `step-${idx + 1}`;
    const label = typeof obj.name === 'string' && obj.name ? obj.name : id;
    const type = typeof obj.type === 'string' && obj.type ? obj.type : 'step';
    const detail =
      typeof obj.toolName === 'string'
        ? obj.toolName
        : typeof obj.expression === 'string'
          ? obj.expression
          : null;
    return { id, label, type, detail };
  }
  return { id: `step-${idx + 1}`, label: `Step ${idx + 1}`, type: 'step', detail: null };
}

const TRIGGER_LABELS: Record<string, string> = {
  manual: 'Manual Trigger',
  schedule: 'Cron Schedule',
  webhook_github: 'GitHub Webhook',
  webhook_slack: 'Slack Webhook',
};

const STEP_TYPE_STYLES: Record<string, string> = {
  transform: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
  action: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  condition: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  delay: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
};

export default function WorkflowsPage() {
  const { toast } = useToast();
  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<WorkflowItem[]>('workflows');
  const [templateSnapshot, saveTemplates] = useWorkspaceSnapshot<WorkflowTemplate[]>('workflow-templates');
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
  const [expandedTemplates,setExpandedTemplates] = useState(false);
  const [templates, setTemplates] = useState(() => templateSnapshot ?? []);
  const [runsByWorkflow, setRunsByWorkflow] = useState<Record<string, WorkflowRunItem[]>>({});
  const [openRuns, setOpenRuns] = useState<Record<string, boolean>>({});
  const [showBuilder, setShowBuilder] = useState(false);
  const [draftChanged, setDraftChanged] = useState(false);
  const savingDraft = useRef(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [fixtures,setFixtures] = useState('{}');
  const [cursors,setCursors] = useState<Record<string,string|null>>({});
  const [samplePayload, setSamplePayload] = useState('{"note":"Sample event"}');
  const [runPayloadId, setRunPayloadId] = useState<string | null>(null);
  const [manualPayload, setManualPayload] = useState('{"note":"Manual run from ActionBridge UI"}');
  const [preview, setPreview] = useState<Array<{ id: string; name: string; status: string; detail?: unknown }> | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [retryPolicy, setRetryPolicy] = useState({ maxAttempts: 3, backoffMs: 1000, backoffType: 'exponential' });

  // Builder state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [triggerType, setTriggerType] = useState<
    'manual' | 'schedule' | 'webhook_github' | 'webhook_slack'
  >('manual');
  const [triggerConfigJson, setTriggerConfigJson] = useState('{}');
  let scheduleConfig: Record<string, unknown> | null = null;
  try {
    const value: unknown = JSON.parse(triggerConfigJson);
    if (value && typeof value === 'object' && !Array.isArray(value)) scheduleConfig = value as Record<string, unknown>;
  } catch { /* Keep invalid JSON visible for the user to correct. */ }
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

  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !snapshot);
  const [saving, setSaving] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [reviewConfirmed, setReviewConfirmed] = useState<Record<string, boolean>>({});
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);
  const [decidingApproval,setDecidingApproval] = useState<string|null>(null);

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
      const { templates } = await apiFetch<{ templates: WorkflowTemplate[] }>('/api/workflows/templates', { signal });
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
    void loadWorkflows(signal).catch((error) => {
      if (signal.aborted) return;
      setListLoadFailed(true);
      setError(error instanceof ApiClientError ? error.message : 'Unable to load workflows.');
    }).finally(() => { if (!signal.aborted) setLoading(false); });
    void loadTemplates(signal);
    return () => controller.abort();
  }, []);

  const resetConsent = (steps: unknown[]) => steps.map((step) => {
    if (step && typeof step === 'object' && (step as Record<string, unknown>).type === 'action') return { ...step, allowAutomatedWrite: false };
    return step;
  });
  useEffect(() => {
    previewRequest.current += 1;
    setPreview(null); setPreviewError(null); setPreviewBusy(false);
    return () => { previewRequest.current += 1; };
  }, [stepsJson, samplePayload, fixtures, showBuilder]);

  const mayReplaceDraft = () => !savingDraft.current && (
    !showBuilder || !draftChanged || window.confirm('Discard your unsaved workflow changes?')
  );

  useEffect(() => {
    if (!showBuilder || !draftChanged) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const beforeNavigate = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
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

  const openNewWorkflow = () => {
    if (!mayReplaceDraft()) return;
    setDraftChanged(false);
    setEditingId(null);
    setFixtures('{}');
    setName('');
    setDescription('');
    setTriggerType('manual');
    setTriggerConfigJson('{}');
    setStepsJson(JSON.stringify([{ id: 'format', name: 'Format Payload', type: 'transform', outputTemplate: { message: 'Triggered at {{trigger.note}}' } }], null, 2));
    setRetryPolicy({ maxAttempts: 3, backoffMs: 1000, backoffType: 'exponential' });
    setShowBuilder(true);
  };
  const editWorkflow = (wf: WorkflowItem, duplicate = false) => {
    if (!mayReplaceDraft()) return;
    setDraftChanged(false);
    setFixtures('{}');
    setEditingId(duplicate ? null : wf.id);
    setName(duplicate ? 'Copy of ' + wf.name : wf.name);
    if (duplicate) setDraftChanged(true);
    setDescription(wf.description);
    setTriggerType(wf.triggerType as WorkflowTemplate['triggerType']);
    setTriggerConfigJson(JSON.stringify(wf.triggerConfig, null, 2));
    setStepsJson(JSON.stringify(resetConsent(wf.steps), null, 2));
    setRetryPolicy(wf.retryPolicy);
    setShowBuilder(true);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const loadTemplateIntoBuilder = (tpl: WorkflowTemplate) => {
    if (!mayReplaceDraft()) return;
    setDraftChanged(true);
    setEditingId(null);
    setSamplePayload(JSON.stringify(tpl.triggerType === 'webhook_github' ? {
      repository:{full_name:'demo/project'},issue:{number:12,title:'Review onboarding',html_url:'https://example.org/issues/12'}
    } : {note:'Review onboarding'},null,2));
    setFixtures(tpl.key === 'youtube-stats-to-notion' ? JSON.stringify({
      fetch_videos:{channelTitle:'Sample channel',videos:[{title:'Demo video',viewCount:120,likeCount:8,url:'https://example.org/video'}]}
    },null,2) : '{}');
    setRetryPolicy(tpl.retryPolicy);
    setName(tpl.name);
    setDescription(tpl.description);
    setTriggerType(tpl.triggerType);
    setTriggerConfigJson(JSON.stringify(tpl.triggerConfig, null, 2));
    setStepsJson(JSON.stringify(resetConsent(tpl.steps), null, 2));
    setShowBuilder(true);
    toast.info(`Loaded "${tpl.name}" template.`);
  };

  const previewWorkflow = async () => {
    const request = ++previewRequest.current;
    setPreviewBusy(true);
    setPreviewError(null);
    setPreview(null);
    try {
      const response = await apiFetch<{ steps: Array<{ id: string; name: string; status: string; detail?: unknown }> }>('/api/workflows/preview', {
        method: 'POST', body: JSON.stringify({ steps: JSON.parse(stepsJson), payload: JSON.parse(samplePayload), fixtures:JSON.parse(fixtures) }),
      });
      if (request === previewRequest.current) setPreview(response.steps);
    } catch (error) {
      if (request === previewRequest.current) setPreviewError(error instanceof Error ? error.message : 'Unable to preview workflow.');
    } finally { if (request === previewRequest.current) setPreviewBusy(false); }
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
      await apiFetch(editingId ? `/api/workflows/${editingId}` : '/api/workflows', {
        method: editingId ? 'PATCH' : 'POST',
        body: JSON.stringify({
          name,
          description,
          triggerType,
          triggerConfig,
          steps,
          retryPolicy,
        }),
      });
      setDraftChanged(false);
      setShowBuilder(false);
      setName('');
      setDescription('');
      setMessage(editingId ? 'Workflow updated.' : 'Workflow created.');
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

  const decideRunApproval = async (workflowId:string,runId:string,stepId:string,decision:'approve'|'deny')=>{
    if (decidingApproval) return;
    if (decision==='approve' && !window.confirm('Approve this exact write once and resume the workflow? An external action may not be reversible.')) return;
    if (decision==='deny' && !window.confirm('Decline this write and stop the remaining workflow? Previously completed actions are not undone.')) return;
    setDecidingApproval(runId);
    try {
      const {run}=await apiFetch<{run:WorkflowRunItem}>(`/api/workflows/${workflowId}/runs/${runId}/approval`,{method:'POST',body:JSON.stringify({stepId,decision})});
      toast.info(run.status==='failed'?(run.errorMessage??'Run stopped.'):run.status==='succeeded'?'Run completed.':'Approval recorded. Follow execution history.');
      await loadRuns(workflowId,true);
    } catch(err) {toast.error(err instanceof Error?err.message:'Could not record workflow approval.');}
    finally {setDecidingApproval(null);}
  };

  const reconcileRun = async (workflowId: string, runId: string) => {
    setReconcilingId(runId);
    try {
      await apiFetch(`/api/workflows/${workflowId}/runs/${runId}/reconcile`, {
        method: 'POST', body: JSON.stringify({ note: reviewNotes[runId], confirmReviewed: reviewConfirmed[runId] === true }),
      });
      toast.success('Review recorded. No actions were replayed.');
      await loadRuns(workflowId);
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : 'Unable to record reconciliation.');
    } finally { setReconcilingId(null); }
  };

  const loadRuns = useCallback(async (workflowId: string, forceOpen = true, background = false, before?:string, selected?:string) => {
    if (historyRequests.current.has(workflowId)) return;
    historyRequests.current.add(workflowId);
    if (forceOpen) setOpenRuns((prev) => ({ ...prev, [workflowId]: true }));
    if (!background) setHistoryLoading(prev => ({ ...prev, [workflowId]: true }));
    setHistoryErrors(prev => ({ ...prev, [workflowId]: '' }));
    try {
      const res = await apiFetch<{ runs: WorkflowRunItem[]; next?:string }>(`/api/workflows/${workflowId}/runs${selected?'?run='+selected:before?'?before='+before:''}`);
      setCursors(prev=>({...prev,[workflowId]:res.next??null}));
      setRunsByWorkflow(prev => ({ ...prev, [workflowId]: before ? [...(prev[workflowId]??[]),...res.runs] : res.runs }));
    } catch (err) {
      setHistoryErrors(prev => ({ ...prev, [workflowId]: err instanceof Error ? err.message : 'Unable to load runs.' }));
    } finally {
      historyRequests.current.delete(workflowId);
      if (!background) setHistoryLoading(prev => ({ ...prev, [workflowId]: false }));
    }
  }, []);

  const openedFromHistory = useRef(false);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const workflow = query.get('workflow');
    const run = query.get('run');
    if (openedFromHistory.current || !workflow || !run || !/^[0-9a-f-]{36}$/i.test(run) || !workflows.some(w=>w.id===workflow)) return;
    openedFromHistory.current = true;
    void loadRuns(workflow,true,false,undefined,run).then(() => requestAnimationFrame(() =>
      document.getElementById('run-'+run)?.scrollIntoView({block:'center'})));
  }, [workflows,loadRuns]);

  const activeHistoryKey = Object.entries(runsByWorkflow)
    .filter(([id, runs]) => openRuns[id] && runs.some((run) => ['queued', 'running', 'retrying'].includes(run.status)))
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

  const runNow = async (wf: WorkflowItem, payload: Record<string, unknown> = { note: 'Manual run from ActionBridge UI' }) => {
    if (runningId) return;
    if (wf.steps.some((step) => step && typeof step === 'object' && (step as Record<string, unknown>).allowAutomatedWrite === true) && !window.confirm('Run this workflow with authorized provider writes? This may change external resources.')) return;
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
    try { const payload: unknown = JSON.parse(manualPayload); if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Expected object'); void runNow(wf, payload as Record<string, unknown>); }
    catch { toast.error('Provide a valid JSON object as the run payload.'); }
  };

  const deleteWorkflow = async (id: string, wfName: string) => {
    if (!window.confirm(`Delete "${wfName}" and its execution history? This cannot be undone.`)) return;
    setError(null);
    try {
      await apiFetch(`/api/workflows/${id}`, { method: 'DELETE' });
      toast.success(`Deleted "${wfName}".`);
      await loadWorkflows();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Failed to delete workflow.';
      setError(msg);
      toast.error(msg);
    }
  };

  const workflowStatus = (wf: WorkflowItem) => !wf.enabled ? 'disabled' : wf.paused ? 'paused' : 'active';
  const counts = { all: workflows.length, active: workflows.filter(wf => workflowStatus(wf) === 'active').length, paused: workflows.filter(wf => workflowStatus(wf) === 'paused').length, disabled: workflows.filter(wf => workflowStatus(wf) === 'disabled').length };
  const normalizedQuery = query.trim().toLowerCase();
  const visibleWorkflows = workflows.filter(wf =>
    (statusFilter === 'all' || workflowStatus(wf) === statusFilter) &&
    (!normalizedQuery || [wf.name, wf.description, TRIGGER_LABELS[wf.triggerType] ?? wf.triggerType].some(value => value.toLowerCase().includes(normalizedQuery)))
  );
  const refreshList = async () => {
    if (listRefreshing) return;
    setListRefreshing(true);
    setError(null);
    try { await loadWorkflows(); }
    catch (err) { setListLoadFailed(true); setError(err instanceof Error ? err.message : 'Unable to refresh workflows.'); }
    finally { setListRefreshing(false); }
  };

  return (
    <div className="ws-page space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Workflows</h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Build and manage event-driven or scheduled automations.
          </p>
        </div>
        <button
          type="button"
          onClick={openNewWorkflow}
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-indigo-500"
        >
          <Plus className="h-4 w-4" />
          New Workflow
        </button>
      </div>

      {message && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          {message}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
        >
          {error}
        </div>
      )}

      {templateLoadFailed && <p role="status" className="text-sm text-[var(--ab-muted-text)]">Workflow templates are temporarily unavailable. <button type="button" className="underline" onClick={() => void loadTemplates()}>Retry templates</button></p>}
      {templates.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
            <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
            Starter Templates {templates.length>2 && <button type="button" className="underline" onClick={()=>setExpandedTemplates(v=>!v)}>{expandedTemplates?"Show fewer":"View all "+templates.length}</button>}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {templates.slice(0, expandedTemplates ? templates.length : 2).map((tpl) => (
              <div
                key={tpl.key}
                className="flex items-center justify-between gap-4 rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs transition hover:border-indigo-300 dark:border-zinc-800 dark:bg-zinc-900/60 dark:hover:border-indigo-500/40"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                    <span>{TRIGGER_LABELS[tpl.triggerType] ?? tpl.triggerType}</span>
                    <span className="text-zinc-400">·</span>
                    <span className="font-mono text-zinc-500 dark:text-zinc-400">
                      {tpl.steps.length} steps
                    </span>
                  </div>
                  <div className="mt-0.5 text-sm font-semibold">{tpl.name}</div>
                  <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    {tpl.description}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => loadTemplateIntoBuilder(tpl)}
                  className="shrink-0 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs font-medium transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-zinc-700 dark:bg-zinc-800/70 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-300"
                >
                  Use Template
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {showBuilder && (
        <form
          onSubmit={createWorkflow}
          onChangeCapture={(event) => {
            if (!(event.target instanceof HTMLElement) || event.target.id !== 'workflow-preview-payload') setDraftChanged(true);
          }}
          className="space-y-4 rounded-2xl border border-indigo-200 bg-white p-6 shadow-sm dark:border-indigo-500/30 dark:bg-zinc-900"
        >
          <div className="flex items-center justify-between border-b border-zinc-100 pb-3 dark:border-zinc-800">
            <div>
              <h2 className="text-base font-semibold">{editingId ? 'Edit workflow' : 'Create workflow'}</h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Supports <code className="font-mono">{'{{trigger.*}}'}</code> and{' '}
                <code className="font-mono">{'{{steps.<id>.*}}'}</code> template bindings across
                transform, action, and condition steps.
              </p>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label htmlFor="workflow-name" className="block text-xs font-medium">Workflow Name</label>
              <input
                type="text"
                required
                id="workflow-name"
                placeholder="e.g. Daily GitHub Issues Digest"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950"
              />
            </div>

            <div>
              <label htmlFor="workflow-trigger-type" className="block text-xs font-medium">Trigger Type</label>
              <select id="workflow-trigger-type"
                value={triggerType}
                onChange={(e) =>
                  setTriggerType(
                    e.target.value as 'manual' | 'schedule' | 'webhook_github' | 'webhook_slack'
                  )
                }
                className="mt-1.5 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950"
              >
                <option value="manual">Manual Trigger</option>
                <option value="schedule">Cron Schedule</option>
                <option value="webhook_github">GitHub Webhook (X-Hub-Signature-256)</option>
                <option value="webhook_slack">Slack Webhook (X-Slack-Signature)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium">Description</label>
            <input
              type="text"
              placeholder="Optional summary of what this automation executes..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950"
            />
          </div>

          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium">Trigger Config (JSON)</label>
              <textarea
                rows={7}
                value={triggerConfigJson}
                onChange={(e) => setTriggerConfigJson(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-zinc-300 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-500 dark:border-zinc-700"
              />
            </div>
            {(triggerType === 'webhook_github' || triggerType === 'webhook_slack') && <div className="ab-panel space-y-3 p-3">
              <p className="text-xs font-medium">Restrict incoming events to a source</p>
              {triggerType==='webhook_github'&&<div>
                <label htmlFor="github-source-mode" className="block text-xs font-medium">GitHub source</label>
                <select id="github-source-mode" value={String(scheduleConfig?.sourceMode??'operator')} disabled={!scheduleConfig}
                  onChange={event=>{if(!scheduleConfig)return;const next:Record<string,unknown>={...scheduleConfig,sourceMode:event.target.value};if(event.target.value==='registered')next.event='issues';setTriggerConfigJson(JSON.stringify(next,null,2));setDraftChanged(true);}}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700">
                  <option value="operator">Operator-managed GitHub webhook</option>
                  <option value="registered">Registered GitHub Issues webhook</option>
                </select>
                <p className="mt-1 text-xs text-[var(--ab-muted-text)]">Registered sources require GitHub administrator access. Save the workflow, then use Manage webhook to generate its signing credential.</p>
              </div>}
              {(triggerType === 'webhook_github' ? [{key:'repositoryId',label:'GitHub repository ID',placeholder:'123456789'}] : [{key:'teamId',label:'Slack workspace ID',placeholder:'T12345678'},{key:'channelId',label:'Slack channel ID (optional)',placeholder:'C12345678'}]).map(field=><div key={field.key}>
                <label htmlFor={'workflow-source-'+field.key} className="block text-xs font-medium">{field.label}</label>
                <input id={'workflow-source-'+field.key} value={String(scheduleConfig?.[field.key]??'')} disabled={!scheduleConfig}
                  onChange={event=>{if(!scheduleConfig)return;const next={...scheduleConfig};const value=event.target.value.trim();if(value)next[field.key]=value;else delete next[field.key];setTriggerConfigJson(JSON.stringify(next,null,2));setDraftChanged(true);}}
                  placeholder={field.placeholder} className="mt-1 w-full rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700" />
              </div>)}
              <p className="text-xs text-[var(--ab-muted-text)]">Blank IDs match the selected registered repository or, in operator mode, sources assigned to your account. Filters do not authorize new sources.</p>
            </div>}
            {triggerType === 'schedule' && <div className="ab-panel space-y-2 p-3">
              <label htmlFor="missed-schedule-policy" className="block text-xs font-medium">Missed scheduled occurrences (UTC)</label>
              <select id="missed-schedule-policy" value={String(scheduleConfig?.missedPolicy ?? 'skip')} disabled={!scheduleConfig}
                onChange={event=>{ if (scheduleConfig) { setTriggerConfigJson(JSON.stringify({...scheduleConfig,missedPolicy:event.target.value},null,2)); setDraftChanged(true); } }}
                className="w-full rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700">
                <option value="skip">Skip missed occurrences (default)</option>
                <option value="run_latest">Run latest missed occurrence</option>
                <option value="catch_up">Catch up to 10 recent occurrences</option>
              </select>
              <p className="text-xs text-[var(--ab-muted-text)]">Cron uses UTC. Recovery is limited to the previous 24 hours and can run late after server sleep. Opt in only if delayed execution is acceptable, including any authorized external writes. Paused or disabled schedules do not backfill when resumed.</p>
              {!scheduleConfig && <p className="text-xs text-[var(--ab-muted-text)]">Correct the trigger configuration JSON to change this policy.</p>}
            </div>}
            <WorkflowStepEditor value={stepsJson} onChange={(value) => { setStepsJson(value); setDraftChanged(true); }} trigger={TRIGGER_LABELS[triggerType] ?? triggerType} />
          </div>

          <section className="ab-panel space-y-3 p-4" aria-label="Workflow preview">
            <div><h3 className="text-sm font-semibold">Test without executing</h3><p className="text-xs text-zinc-500">Evaluate transforms and conditions with sample data. Sample read results let you preview downstream mappings. Preview stops at writes or reads without samples. No provider calls or saved runs.</p></div>
            <label className="block text-xs font-medium">Sample trigger payload<textarea rows={3} id="workflow-preview-payload" value={samplePayload} onChange={(event) => setSamplePayload(event.target.value)} className="mt-1 w-full rounded-lg border border-zinc-300 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 dark:border-zinc-700" /></label>
            <details><summary className="cursor-pointer text-sm">Sample read results · preview only</summary>
              <label className="block text-xs">JSON keyed by read step ID<textarea rows={5} className="mt-2 block w-full rounded-lg bg-zinc-950 p-3 font-mono text-white" value={fixtures} onChange={e=>setFixtures(e.target.value)} /></label>
            </details>
            <button type="button" disabled={previewBusy} onClick={() => void previewWorkflow()} className="rounded-lg bg-zinc-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900">{previewBusy ? 'Previewing…' : 'Preview workflow'}</button>
            {previewError && <p role="alert" className="text-sm text-rose-600 dark:text-rose-300">{previewError}</p>}
            {preview && <div className="space-y-2" aria-live="polite"><p className="text-xs font-medium">Preview results · no provider calls</p>{preview.map((step) => <div key={step.id} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800"><div className="flex flex-wrap justify-between gap-2 text-xs"><span className="font-semibold">{step.name}</span><span className="font-mono">{step.status.replaceAll('_', ' ')}</span></div>{step.detail !== undefined && <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(step.detail, null, 2)}</pre>}</div>)}</div>}
          </section>

          <fieldset className="grid gap-3 rounded-xl border border-zinc-200 p-4 sm:grid-cols-3 dark:border-zinc-800">
            <legend className="px-2 text-xs font-semibold">Retry policy</legend>
            <label className="text-xs font-medium">Maximum attempts<input type="number" min={1} max={10} required className="mt-1 w-full rounded-lg border border-zinc-300 p-2 dark:border-zinc-700 dark:bg-zinc-950" value={retryPolicy.maxAttempts} onChange={(e) => setRetryPolicy({ ...retryPolicy, maxAttempts: Number(e.target.value) })} /></label>
            <label className="text-xs font-medium">Backoff (milliseconds)<input type="number" min={10} max={60000} required className="mt-1 w-full rounded-lg border border-zinc-300 p-2 dark:border-zinc-700 dark:bg-zinc-950" value={retryPolicy.backoffMs} onChange={(e) => setRetryPolicy({ ...retryPolicy, backoffMs: Number(e.target.value) })} /></label>
            <label className="text-xs font-medium">Backoff type<select className="mt-1 w-full rounded-lg border border-zinc-300 p-2 dark:border-zinc-700 dark:bg-zinc-950" value={retryPolicy.backoffType} onChange={(e) => setRetryPolicy({ ...retryPolicy, backoffType: e.target.value })}><option value="exponential">Exponential</option><option value="fixed">Fixed</option></select></label>
          </fieldset>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => { if (mayReplaceDraft()) setShowBuilder(false); }}
              className="rounded-xl border border-zinc-300 px-4 py-2 text-xs font-medium transition hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-500 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Workflow'}
            </button>
          </div>
        </form>
      )}

      {<section className="ws-workflow-toolbar" aria-label="Workflow library">
        <div className="ws-workflow-toolbar-head"><div><h2>Workflow library</h2><p>{loading ? 'Workflow library' : listLoadFailed ? 'List may be out of date' : visibleWorkflows.length + ' of ' + counts.all + ' workflows'}</p></div><button type="button" className="ab-secondary-button" disabled={loading || listRefreshing} onClick={() => void refreshList()}><RefreshCcw size={15} className={listRefreshing ? 'animate-spin' : ''}/> Refresh workflows</button></div>
        <div className="ws-workflow-filters"><label className="ws-workflow-search"><Search size={16}/><input aria-label="Search workflows" placeholder="Search name, description or trigger" value={query} onChange={e=>setQuery(e.target.value)}/></label>
        <div className="ws-workflow-tabs" role="group" aria-label="Filter workflow status">{(['all','active','paused','disabled'] as const).map(status=><button key={status} type="button" aria-pressed={statusFilter===status} onClick={()=>setStatusFilter(status)}>{status[0]?.toUpperCase()+status.slice(1)} <span>{loading ? '—' : counts[status]}</span></button>)}</div></div>
      </section>}
      {loading ? (
        <PageSkeleton rows={3} />
      ) : listLoadFailed && workflows.length === 0 ? (
        <div className="ab-panel p-6 text-center" role="status">Workflow library unavailable. Use Refresh workflows to retry.</div>
      ) : workflows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/80 p-12 text-center dark:border-zinc-800 dark:bg-zinc-900/40">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
            <WorkflowIcon className="h-6 w-6" />
          </div>
          <div className="mt-3 text-sm font-semibold">No workflows configured</div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Load one of the templates above or create a custom multi-step workflow.
          </p>
        </div>
      ) : visibleWorkflows.length === 0 ? (
        <div className="ab-panel space-y-3 p-8 text-center"><h3 className="text-sm font-semibold">No matching workflows</h3><p className="text-xs text-[var(--ab-muted-text)]">Try a different search or status.</p><button type="button" className="ab-secondary-button" onClick={()=>{setQuery('');setStatusFilter('all');}}>Clear filters</button></div>
      ) : (
        <div className="space-y-4">
          {visibleWorkflows.map((wf) => {
            const runs = runsByWorkflow[wf.id];
            const isRunsOpen = Boolean(openRuns[wf.id]);
            const parsedSteps = wf.steps.map(parseStepSummary);

            return (
              <div
                key={wf.id}
                className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs transition hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/60 dark:hover:border-zinc-700"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold">{wf.name}</h3>
                      <span className="rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-[11px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                        {wf.triggerType}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          !wf.enabled
                            ? 'bg-zinc-500/15 text-zinc-700 dark:text-zinc-300'
                            : wf.paused
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        }`}
                      >
                        {!wf.enabled ? 'Disabled' : wf.paused ? 'Paused' : 'Active'}
                      </span>
                    </div>
                    {wf.description && (
                      <p className="text-xs text-zinc-600 dark:text-zinc-400">{wf.description}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-zinc-500">
                      <span>{wf.steps.length} step(s)</span>
                      <span>
                        Retries: {wf.retryPolicy.maxAttempts}x {wf.retryPolicy.backoffType}
                      </span>
                      {wf.lastRunAt && (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          Last run: {new Date(wf.lastRunAt).toLocaleString()}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => editWorkflow(wf)} className="rounded-xl border border-zinc-200 px-3 py-1.5 text-xs font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800" aria-label={'Edit ' + wf.name}>Edit</button>
                    <button type="button" onClick={() => editWorkflow(wf, true)} className="rounded-xl border border-zinc-200 px-3 py-1.5 text-xs font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800" aria-label={'Duplicate ' + wf.name}>Duplicate</button>
                    <button
                      type="button"
                      disabled={runningId !== null || wf.paused || !wf.enabled}
                      onClick={() => void runNow(wf)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-500 disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {runningId === wf.id ? 'Running...' : 'Run Now'}
                    </button>
                    <button type="button" disabled={runningId !== null || wf.paused || !wf.enabled} onClick={() => { setManualPayload('{"note":"Manual run from ActionBridge UI"}'); setRunPayloadId(runPayloadId === wf.id ? null : wf.id); }} className="ab-secondary-button text-xs disabled:opacity-40">Run with payload</button>
                    <button
                      type="button"
                      onClick={() => togglePaused(wf)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:hover:bg-zinc-800"
                    >
                      <Pause className="h-3.5 w-3.5" /> {wf.paused ? 'Resume' : 'Pause'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleRuns(wf.id)}
                      className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:hover:bg-zinc-800"
                    >
                      {isRunsOpen ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                      View Runs
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteWorkflow(wf.id, wf.name)}
                      className="rounded-xl border border-rose-200 px-2.5 py-1.5 text-xs text-rose-600 transition hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/10"
                      aria-label={`Delete ${wf.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {runPayloadId === wf.id && <section aria-label="Manual run payload" className="ab-panel mt-4 space-y-3 p-4"><label className="block text-xs font-medium">Trigger payload<textarea aria-label="Trigger payload" rows={4} value={manualPayload} onChange={(e) => setManualPayload(e.target.value)} className="mt-2 w-full rounded-lg bg-zinc-950 p-3 font-mono text-xs text-white" /></label><p className="text-xs text-[var(--ab-muted-text)]">This is a real execution, not a preview. The supplied JSON becomes trigger data.</p><div className="flex gap-2"><button type="button" className="ab-primary-button" onClick={() => runCustom(wf)} disabled={runningId !== null}>Execute with payload</button><button type="button" className="ab-secondary-button" onClick={() => setRunPayloadId(null)}>Cancel run</button></div></section>}
                {wf.triggerType==='webhook_github'&&<GitHubWebhookSetup workflowId={wf.id} registeredMode={wf.triggerConfig.sourceMode==='registered'}/>}
                {/* Visual Step Pipeline Diagram */}
                <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-zinc-100 bg-zinc-50/80 px-3.5 py-2.5 dark:border-zinc-800/80 dark:bg-zinc-950/60">
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
                    {TRIGGER_LABELS[wf.triggerType] ?? wf.triggerType}
                  </div>
                  {parsedSteps.map((step) => (
                    <div key={step.id} className="flex items-center gap-2">
                      <ArrowRight className="h-3.5 w-3.5 text-zinc-400" />
                      <div
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] ${
                          STEP_TYPE_STYLES[step.type] ??
                          'border-zinc-200 bg-white text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
                        }`}
                      >
                        <span className="font-mono text-[10px] uppercase opacity-75">
                          {step.type}
                        </span>
                        <span className="font-medium">{step.label}</span>
                        {step.detail && (
                          <span className="font-mono text-[10px] opacity-80">({step.detail})</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {isRunsOpen && (
                  <div className="mt-4 space-y-2.5 border-t border-zinc-100 pt-4 dark:border-zinc-800">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold">Execution history</h3>
                        {activeHistoryKey.split(',').includes(wf.id) && (
                          <p className="mt-1 text-xs text-[var(--ab-muted-text)]">Active runs refresh for up to one minute while this history is open.</p>
                        )}
                      </div>
                      <button type="button" className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs dark:border-zinc-700" disabled={historyLoading[wf.id]} onClick={() => void loadRuns(wf.id, false)}>Refresh runs</button>
                    </div>
                    {cursors[wf.id] && <button type="button" className="ab-secondary-button" disabled={historyLoading[wf.id]} onClick={()=>void loadRuns(wf.id,false,false,cursors[wf.id]!)}>Load older runs</button>}
                    {historyErrors[wf.id] && <p role="alert" className="text-xs text-rose-600 dark:text-rose-300">{historyErrors[wf.id]}{runs ? ' Showing the last loaded history.' : ' Use Refresh runs to retry.'}</p>}
                    {historyLoading[wf.id] && <p role="status" className="text-xs text-[var(--ab-muted-text)]">Loading execution history…</p>}
                    {runs && runs.length === 0 && !historyErrors[wf.id] && !historyLoading[wf.id] ? (
                      <div className="text-xs text-zinc-500">No runs recorded yet.</div>
                    ) : (
                      (runs ?? []).map((run) => {
                        const isSuccess = run.status === 'succeeded';
                        return (
                          <div
                            key={run.id} id={'run-'+run.id}
                            className="rounded-xl border border-zinc-200 bg-zinc-50/90 p-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`h-2 w-2 rounded-full ${
                                    isSuccess ? 'bg-emerald-500' : run.status === 'failed' ? 'bg-rose-500' : 'bg-amber-500'
                                  }`}
                                />
                                <span className="font-mono font-semibold">
                                  Run {run.id.slice(0, 8)} · {run.status} (attempt {run.attempt})
                                </span>
                                <span className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[10px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                                  {run.triggerSource}
                                </span>
                              </div>
                              <span className="font-mono text-[11px] text-zinc-500">
                                {new Date(run.createdAt).toLocaleString()}
                              </span>
                            </div>

                            {run.errorMessage && (
                              <div className="mt-2 rounded-lg border border-rose-500/20 bg-rose-500/10 px-2.5 py-1.5 text-rose-700 dark:text-rose-300">
                                {run.errorMessage}
                              </div>
                            )}

                            {run.status === 'awaiting_approval' && run.steps.filter(step=>step.status==='awaiting_approval').map(step=>(
                              <div key={step.stepId} className="mt-3 space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
                                <p className="font-semibold">Approval required · {step.stepId}</p>
                                <p>{step.approvalSummary ?? 'Review the resolved action before resuming.'}</p>
                                <p className="text-xs font-medium">Expires: {step.approvalExpiresAt?new Date(step.approvalExpiresAt).toLocaleString():'Unavailable'}</p>
                                <details open><summary className="cursor-pointer font-medium">Resolved inputs (redacted)</summary>
                                  <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-white p-3 text-xs dark:bg-zinc-950">{JSON.stringify(step.inputSnapshot??{},null,2)}</pre>
                                </details>
                                <p className="text-xs">Approval authorizes this exact write once. Declining stops remaining steps; previously completed actions are not undone.</p>
                                <div className="flex flex-wrap gap-2">
                                  <button type="button" disabled={decidingApproval!==null} onClick={()=>void decideRunApproval(wf.id,run.id,step.stepId,'approve')} className="rounded-lg bg-zinc-900 px-3 py-2 font-semibold text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900">Approve and resume</button>
                                  <button type="button" disabled={decidingApproval!==null} onClick={()=>void decideRunApproval(wf.id,run.id,step.stepId,'deny')} className="rounded-lg border border-amber-400 px-3 py-2 font-medium disabled:opacity-50">Decline and stop</button>
                                </div>
                              </div>
                            ))}
                            {run.status === 'needs_review' && (
                              <div className="mt-3 space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
                                <p className="font-semibold">External effects need review</p>
                                <p>Inspect the connected provider and activity log. An interrupted action may already have executed. Recording this review does not replay or undo anything.</p>
                                <label className="block" htmlFor={`review-${run.id}`}>What did you find?</label>
                                <textarea id={`review-${run.id}`} rows={3} maxLength={2000} value={reviewNotes[run.id] ?? ''} onChange={(event) => setReviewNotes((prev) => ({ ...prev, [run.id]: event.target.value }))} className="w-full rounded-lg border border-amber-400 bg-white p-2 text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100" />
                                <label className="flex items-start gap-2"><input type="checkbox" checked={reviewConfirmed[run.id] ?? false} onChange={(event) => setReviewConfirmed((prev) => ({ ...prev, [run.id]: event.target.checked }))} /> I reviewed the external effects and understand this does not rerun the workflow.</label>
                                <button type="button" disabled={reconcilingId !== null || !reviewConfirmed[run.id] || (reviewNotes[run.id]?.trim().length ?? 0) < 10} onClick={() => void reconcileRun(wf.id, run.id)} className="rounded-lg bg-amber-800 px-3 py-2 font-semibold text-white disabled:opacity-50">Record reconciliation</button>
                              </div>
                            )}
                            {run.reconciliationNote && (
                              <div className="mt-2 rounded-lg border border-zinc-200 p-2 dark:border-zinc-700">
                                <p className="font-semibold">Recorded review {run.reconciledAt ? new Date(run.reconciledAt).toLocaleString() : ''}</p>
                                <p className="whitespace-pre-wrap break-words">{run.reconciliationNote}</p>
                              </div>
                            )}

                            <div className="mt-2.5 flex flex-wrap items-center gap-2">
                              {run.steps.map((s) => (
                                <span
                                  key={s.stepId}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 font-mono text-[11px] dark:border-zinc-800 dark:bg-zinc-900"
                                >
                                  <span
                                    className={`h-1.5 w-1.5 rounded-full ${
                                      s.status === 'succeeded' ? 'bg-emerald-500' : 'bg-rose-500'
                                    }`}
                                  />
                                  <span>{s.stepId}:</span>
                                  <span className="font-medium">{s.status}</span>
                                  {s.durationMs !== null && (
                                    <span className="text-zinc-400">({s.durationMs}ms)</span>
                                  )}
                                </span>
                              ))}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
