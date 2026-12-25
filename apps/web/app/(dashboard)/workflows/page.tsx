'use client';

import { lateRun, overdueBy } from '@/lib/late';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useConfirm } from '@/components/app/ConfirmProvider';
import { PageHeader, Tag, ago } from '@/components/app/ui';
import { MoreMenu } from '@/components/app/MoreMenu';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { PageSkeleton } from '@/components/Skeleton';
import { GitHubWebhookSetup } from '@/components/GitHubWebhookSetup';
import { IncomingWebhookSetup } from '@/components/IncomingWebhookSetup';
import { WorkflowStepEditor } from '@/components/WorkflowStepEditor';
import { useToast } from '@/components/ToastProvider';
import { ApiClientError, apiFetch } from '@/lib/api';
import {
  TRIGGER_OPTIONS, WEEKDAYS, describeSteps, describeTrigger, readSchedule, sampleFor, variablesFor, writeSchedule, type TriggerType,
} from '@/lib/workflow-triggers';

interface WorkflowTemplate {
  key: string;
  name: string;
  description: string;
  triggerType: TriggerType;
  triggerConfig: Record<string, unknown>;
  steps: unknown[];
  retryPolicy: { maxAttempts: number; backoffMs: number; backoffType: 'exponential' | 'fixed' };
}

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

function readPath(value: unknown, path: string): string {
  const found = path.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), value);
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

export default function WorkflowsPage() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const [cronCustom, setCronCustom] = useState(false);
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
  const [triggerType, setTriggerType] = useState<TriggerType>('manual');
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
    if (step && typeof step === 'object' && ['action', 'http'].includes(String((step as Record<string, unknown>).type))) return { ...step, allowAutomatedWrite: false };
    return step;
  });
  useEffect(() => {
    previewRequest.current += 1;
    setPreview(null); setPreviewError(null); setPreviewBusy(false);
    return () => { previewRequest.current += 1; };
  }, [stepsJson, samplePayload, fixtures, showBuilder]);

  const closeBuilder = async () => {
    if (savingDraft.current) return;
    if (draftChanged && !(await confirm({ title: 'Discard changes?', body: 'Discard your unsaved workflow changes?', action: 'Discard', cancel: 'Keep editing', danger: true }))) return;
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

  // These open the editor from the list, which is hidden while a draft is open.
  const openNewWorkflow = () => {
    setCronCustom(false);
    setSamplePayload(JSON.stringify(sampleFor('manual'), null, 2));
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
    setCronCustom(false);
    setSamplePayload(JSON.stringify(sampleFor(wf.triggerType), null, 2));
    setDraftChanged(false);
    setFixtures('{}');
    setEditingId(duplicate ? null : wf.id);
    setName(duplicate ? 'Copy of ' + wf.name : wf.name);
    if (duplicate) setDraftChanged(true);
    setDescription(wf.description);
    setTriggerType(wf.triggerType as TriggerType);
    setTriggerConfigJson(JSON.stringify(wf.triggerConfig, null, 2));
    setStepsJson(JSON.stringify(resetConsent(wf.steps), null, 2));
    setRetryPolicy(wf.retryPolicy);
    setShowBuilder(true);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const loadTemplateIntoBuilder = (tpl: WorkflowTemplate) => {
    setCronCustom(false);
    setDraftChanged(true);
    setEditingId(null);
    setSamplePayload(JSON.stringify(sampleFor(tpl.triggerType), null, 2));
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
    if (!(await confirm(decision === 'approve'
      ? { title: 'Approve and resume?', body: 'Approve this exact write once and resume the workflow? An external action may not be reversible.', action: 'Approve', cancel: 'Go back' }
      : { title: 'Decline and stop?', body: 'Decline this write and stop the remaining workflow? Previously completed actions are not undone.', action: 'Decline and stop', cancel: 'Go back', danger: true }))) return;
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
    if (wf.steps.some((step) => step && typeof step === 'object' && (step as Record<string, unknown>).allowAutomatedWrite === true)
      && !(await confirm({ title: `Run "${wf.name}"?`, body: 'Run this workflow with authorized provider writes? This may change external resources.', action: 'Run', cancel: 'Go back' }))) return;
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
    if (!(await confirm({ title: `Delete "${wfName}"?`, body: `Delete "${wfName}" and its execution history? This cannot be undone.`, action: 'Delete', cancel: 'Keep it', danger: true }))) return;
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
    (!normalizedQuery || [wf.name, wf.description, describeTrigger(wf.triggerType, wf.triggerConfig), describeSteps(wf.steps)].some(value => value.toLowerCase().includes(normalizedQuery)))
  );
  const refreshList = async () => {
    if (listRefreshing) return;
    setListRefreshing(true);
    setError(null);
    try { await loadWorkflows(); }
    catch (err) { setListLoadFailed(true); setError(err instanceof Error ? err.message : 'Unable to refresh workflows.'); }
    finally { setListRefreshing(false); }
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
  } catch { /* The raw box keeps what was typed until it parses again. */ }

  const builder = (
    <form
      onSubmit={createWorkflow}
      onChangeCapture={(event) => {
        if (!(event.target instanceof HTMLElement) || !event.target.closest('[data-testing]')) setDraftChanged(true);
      }}
      className="ws-stack"
    >
      <div className="ws-between">
        <div><h2>{editingId ? 'Edit automation' : 'New automation'}</h2><p className="ws-muted ws-small">Nothing changes until you save.</p></div>
        <div className="ws-row">
          <button type="button" className="ws-btn" onClick={() => void closeBuilder()}>Cancel</button>
          <button type="submit" className="ws-btn ws-btn-pri" disabled={saving}>{saving ? 'Saving...' : 'Save automation'}</button>
        </div>
      </div>
      {error && <div role="alert" className="ws-notice" data-tone="deny">{error}</div>}

      <div className="ws-two !gap-3">
        <label className="ws-field" htmlFor="workflow-name">Automation name
          <input className="ws-input" type="text" required id="workflow-name" placeholder="Tell the team about new issues" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="ws-field">Description (optional)
          <input className="ws-input" type="text" placeholder="What it is for" value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
      </div>

      <div className="ws-builder">
        <div className="ws-stack">
          <section className="ws-card ws-pad ws-stack" aria-label="Trigger">
            <div><span className="ws-when">When</span></div>
            <label className="ws-field" htmlFor="workflow-trigger-type">This happens
              <select className="ws-input" id="workflow-trigger-type" value={triggerType} onChange={(e) => chooseTrigger(e.target.value as TriggerType)}>
                {TRIGGER_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            {!scheduleConfig && <p className="ws-notice" data-tone="deny">Correct the trigger JSON under Advanced to change these settings.</p>}

            {triggerType === 'schedule' && <>
              <div className="ws-two !gap-3">
                <label className="ws-field">How often
                  <select className="ws-input" value={schedule.kind} disabled={!scheduleConfig}
                    onChange={(event) => {
                      const kind = event.target.value as 'hourly' | 'daily' | 'weekly' | 'custom';
                      setCronCustom(kind === 'custom');
                      if (kind !== 'custom') patchTrigger({ cron: writeSchedule(kind, scheduleTime, scheduleDay) });
                    }}>
                    <option value="hourly">Every hour</option><option value="daily">Every day</option><option value="weekly">Every week</option><option value="custom">Custom (cron)</option>
                  </select>
                </label>
                {(schedule.kind === 'daily' || schedule.kind === 'weekly') && <label className="ws-field">At (UTC)
                  <input className="ws-input" type="time" value={scheduleTime} disabled={!scheduleConfig}
                    onChange={(event) => { if (event.target.value) patchTrigger({ cron: writeSchedule(schedule.kind, event.target.value, scheduleDay) }); }} />
                </label>}
                {schedule.kind === 'weekly' && <label className="ws-field">On
                  <select className="ws-input" value={scheduleDay} disabled={!scheduleConfig} onChange={(event) => patchTrigger({ cron: writeSchedule('weekly', scheduleTime, Number(event.target.value)) })}>
                    {WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}
                  </select>
                </label>}
                {schedule.kind === 'custom' && <label className="ws-field">Cron expression (UTC)
                  <input className="ws-input ws-mono" type="text" value={cron} disabled={!scheduleConfig} placeholder="*/15 * * * *" onChange={(event) => patchTrigger({ cron: event.target.value })} />
                </label>}
              </div>
              <label className="ws-field" htmlFor="missed-schedule-policy">If a run is missed
                <select className="ws-input" id="missed-schedule-policy" value={String(scheduleConfig?.missedPolicy ?? 'skip')} disabled={!scheduleConfig} onChange={(event) => patchTrigger({ missedPolicy: event.target.value })}>
                  <option value="skip">Skip it (default)</option>
                  <option value="run_latest">Run the latest missed one</option>
                  <option value="catch_up">Catch up, up to 10 recent ones</option>
                </select>
              </label>
              <p className="ws-small ws-muted">Times are UTC. Recovery is limited to the previous 24 hours and can run late after the server sleeps. Opt in only if a delayed run is acceptable, including any authorized writes. Paused or disabled schedules do not backfill.</p>
            </>}

            {triggerType === 'webhook_incoming' && <p className="ws-small ws-muted">Save the automation, then create its address from the list. The JSON your app sends becomes the trigger data: a field named "status" is {'{{trigger.status}}'}.</p>}

            {triggerType === 'webhook_github' && <div>
              <label className="ws-field" htmlFor="github-source-mode">GitHub source
                <select className="ws-input" id="github-source-mode" aria-label="GitHub source" value={String(scheduleConfig?.sourceMode ?? 'operator')} disabled={!scheduleConfig}
                  onChange={(event) => patchTrigger({ sourceMode: event.target.value, ...(event.target.value === 'registered' ? { event: 'issues' } : {}) })}>
                  <option value="operator">Operator-managed GitHub webhook</option>
                  <option value="registered">Registered GitHub Issues webhook</option>
                </select>
              </label>
              <p className="ws-small ws-muted mt-1">Registered sources need GitHub administrator access. Save first, then use Manage webhook to create the signing secret.</p>
            </div>}
            {(triggerType === 'webhook_github' || triggerType === 'webhook_slack') && <>
              {(triggerType === 'webhook_github'
                ? [{ key: 'repositoryId', label: 'Only this repository (GitHub ID, optional)', placeholder: '123456789' }]
                : [{ key: 'teamId', label: 'Slack workspace ID', placeholder: 'T12345678' }, { key: 'channelId', label: 'Only this channel (ID, optional)', placeholder: 'C12345678' }]
              ).map((field) => (
                <label key={field.key} className="ws-field" htmlFor={'workflow-source-' + field.key}>{field.label}
                  <input className="ws-input" id={'workflow-source-' + field.key} value={String(scheduleConfig?.[field.key] ?? '')} disabled={!scheduleConfig} placeholder={field.placeholder} onChange={(event) => patchTrigger({ [field.key]: event.target.value.trim() })} />
                </label>
              ))}
              <p className="ws-small ws-muted">Blank IDs match the registered repository or, in operator mode, sources assigned to your account. Filters do not authorize new sources.</p>
            </>}
          </section>
          <div className="ws-flow-link" aria-hidden="true" />
          <WorkflowStepEditor value={stepsJson} onChange={(value) => { setStepsJson(value); setDraftChanged(true); }} trigger={TRIGGER_OPTIONS.find((option) => option.value === triggerType)?.short ?? triggerType} triggerType={triggerType} />
        </div>

        <div className="ws-stack">
          <section className="ws-card ws-pad ws-stack" aria-label="Workflow preview" data-testing>
            <div><h3>Try it without sending</h3><p className="ws-small ws-muted">Runs your steps on made-up data. Nothing leaves ActionBridge, and it stops before any write.</p></div>
            {variablesFor(triggerType).map((variable) => (
              <label key={variable.path} className="ws-field">Sample: {variable.label.toLowerCase()}
                <input className="ws-input" disabled={!sample} value={sample ? readPath(sample, variable.path) : ''}
                  onChange={(event) => { if (sample) setSamplePayload(JSON.stringify(writePath(sample, variable.path, typeof variable.sample === 'number' && event.target.value !== '' && Number.isFinite(Number(event.target.value)) ? Number(event.target.value) : event.target.value), null, 2)); }} />
              </label>
            ))}
            <details className="ws-small">
              <summary className="font-semibold">Sample data as JSON</summary>
              <label className="ws-field mt-2">Sample trigger payload<textarea className="ws-input ws-mono" rows={6} id="workflow-preview-payload" value={samplePayload} onChange={(event) => setSamplePayload(event.target.value)} /></label>
              <label className="ws-field mt-2">Sample read results, keyed by read step ID<textarea className="ws-input ws-mono" rows={5} value={fixtures} onChange={(e) => setFixtures(e.target.value)} /></label>
            </details>
            <button type="button" className="ws-btn" disabled={previewBusy} onClick={() => void previewWorkflow()}>{previewBusy ? 'Testing…' : 'Test steps'}</button>
            {previewError && <p role="alert" className="ws-notice" data-tone="deny">{previewError}</p>}
            {preview && <div className="ws-stack !gap-2" aria-live="polite">
              <p className="ws-small font-semibold">Test results. Nothing was sent.</p>
              {preview.map((step) => <div key={step.id} className="rounded-[10px] border border-[var(--ab-border)] p-3">
                <div className="ws-between ws-small"><strong>{step.name}</strong><Tag>{step.status.replaceAll('_', ' ')}</Tag></div>
                {step.detail !== undefined && <pre className="ws-code mt-2">{JSON.stringify(step.detail, null, 2)}</pre>}
              </div>)}
            </div>}
          </section>

          <details className="ws-card ws-pad">
            <summary className="font-semibold">Advanced</summary>
            <div className="ws-stack mt-3">
              <fieldset className="ws-stack !gap-3">
                <legend className="ws-small font-semibold mb-2">If a step fails</legend>
                <label className="ws-field">Maximum attempts<input className="ws-input" type="number" min={1} max={10} required value={retryPolicy.maxAttempts} onChange={(e) => setRetryPolicy({ ...retryPolicy, maxAttempts: Number(e.target.value) })} /></label>
                <label className="ws-field">Wait between tries (milliseconds)<input className="ws-input" type="number" min={10} max={60000} required value={retryPolicy.backoffMs} onChange={(e) => setRetryPolicy({ ...retryPolicy, backoffMs: Number(e.target.value) })} /></label>
                <label className="ws-field">How the wait grows<select className="ws-input" value={retryPolicy.backoffType} onChange={(e) => setRetryPolicy({ ...retryPolicy, backoffType: e.target.value })}><option value="exponential">Longer each time</option><option value="fixed">Always the same</option></select></label>
              </fieldset>
              <label className="ws-field">Trigger settings (JSON)<textarea className="ws-input ws-mono" rows={6} value={triggerConfigJson} onChange={(e) => setTriggerConfigJson(e.target.value)} /></label>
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
            {activeHistoryKey.split(',').includes(wf.id) && <p className="ws-small ws-muted">Active runs refresh for up to one minute while this history is open.</p>}
          </div>
          <button type="button" className="ws-btn ws-btn-sm" disabled={historyLoading[wf.id]} onClick={() => void loadRuns(wf.id, false)}>Refresh runs</button>
        </div>
        {cursors[wf.id] && <button type="button" className="ws-btn ws-btn-sm justify-self-start" disabled={historyLoading[wf.id]} onClick={() => void loadRuns(wf.id, false, false, cursors[wf.id]!)}>Load older runs</button>}
        {historyErrors[wf.id] && <p role="alert" className="ws-notice" data-tone="deny">{historyErrors[wf.id]}{runs ? ' Showing the last loaded history.' : ' Use Refresh runs to retry.'}</p>}
        {historyLoading[wf.id] && <p role="status" className="ws-small ws-muted">Loading execution history…</p>}
        {runs && runs.length === 0 && !historyErrors[wf.id] && !historyLoading[wf.id] ? <p className="ws-small ws-muted">No runs recorded yet.</p> : (runs ?? []).map((run) => (
          <div key={run.id} id={'run-' + run.id} className="ws-stack !gap-2 rounded-[10px] border border-[var(--ab-border)] p-3">
            <div className="ws-between">
              <div className="ws-row">
                <Tag tone={run.status === 'succeeded' ? 'ok' : run.status === 'failed' ? 'deny' : 'wait'}>{run.status.replaceAll('_', ' ')}</Tag>
                <span className="ws-small">Run {run.id.slice(0, 8)}, attempt {run.attempt}, {run.triggerSource}</span>
                {lateRun(run.triggerPayload?.scheduledAt, run.startedAt) && <Tag tone="wait">ran {lateRun(run.triggerPayload?.scheduledAt, run.startedAt)} late</Tag>}
              </div>
              <span className="ws-small ws-muted">{new Date(run.createdAt).toLocaleString()}</span>
            </div>
            {run.errorMessage && <div className="ws-notice" data-tone="deny">{run.errorMessage}</div>}
            {run.status === 'awaiting_approval' && run.steps.filter((step) => step.status === 'awaiting_approval').map((step) => (
              <div key={step.stepId} className="ws-notice ws-stack !gap-2" data-tone="wait">
                <p className="font-semibold">Approval required · {step.stepId}</p>
                <p>{step.approvalSummary ?? 'Review the resolved action before resuming.'}</p>
                <p className="ws-small ws-muted">Expires: {step.approvalExpiresAt ? new Date(step.approvalExpiresAt).toLocaleString() : 'Unavailable'}</p>
                <details open><summary className="ws-small font-semibold">Resolved inputs (redacted)</summary><pre className="ws-code mt-2">{JSON.stringify(step.inputSnapshot ?? {}, null, 2)}</pre></details>
                <p className="ws-small">Approval authorizes this exact write once. Declining stops remaining steps; previously completed actions are not undone.</p>
                <div className="ws-row">
                  <button type="button" className="ws-btn ws-btn-pri ws-btn-sm" disabled={decidingApproval !== null} onClick={() => void decideRunApproval(wf.id, run.id, step.stepId, 'approve')}>Approve and resume</button>
                  <button type="button" className="ws-btn ws-btn-bad ws-btn-sm" disabled={decidingApproval !== null} onClick={() => void decideRunApproval(wf.id, run.id, step.stepId, 'deny')}>Decline and stop</button>
                </div>
              </div>
            ))}
            {run.status === 'needs_review' && (
              <div className="ws-notice ws-stack !gap-2" data-tone="wait">
                <p className="font-semibold">External effects need review</p>
                <p className="ws-small">Inspect the connected app and activity log. An interrupted action may already have executed. Recording this review does not replay or undo anything.</p>
                <label className="ws-field" htmlFor={`review-${run.id}`}>What did you find?
                  <textarea className="ws-input" id={`review-${run.id}`} rows={3} maxLength={2000} value={reviewNotes[run.id] ?? ''} onChange={(event) => setReviewNotes((prev) => ({ ...prev, [run.id]: event.target.value }))} />
                </label>
                <label className="ws-check"><input type="checkbox" checked={reviewConfirmed[run.id] ?? false} onChange={(event) => setReviewConfirmed((prev) => ({ ...prev, [run.id]: event.target.checked }))} />I reviewed the external effects and understand this does not rerun the workflow.</label>
                <button type="button" className="ws-btn ws-btn-sm justify-self-start" disabled={reconcilingId !== null || !reviewConfirmed[run.id] || (reviewNotes[run.id]?.trim().length ?? 0) < 10} onClick={() => void reconcileRun(wf.id, run.id)}>Record reconciliation</button>
              </div>
            )}
            {run.reconciliationNote && <div className="ws-small"><p className="font-semibold">Recorded review {run.reconciledAt ? new Date(run.reconciledAt).toLocaleString() : ''}</p><p className="ws-muted ws-break">{run.reconciliationNote}</p></div>}
            <div className="ws-chips">
              {run.steps.map((step) => <span key={step.stepId} className="ws-chip"><strong>{step.stepId}</strong>{step.status.replaceAll('_', ' ')}{step.durationMs !== null ? `, ${step.durationMs}ms` : ''}</span>)}
            </div>
          </div>
        ))}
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
          <p className="ws-small">{describeTrigger(wf.triggerType, wf.triggerConfig)}: {describeSteps(wf.steps)}</p>
          {wf.triggerType === 'schedule' && wf.enabled && !wf.paused && overdueBy(wf.nextRunAt) && <p className="ws-small ws-notice" data-tone="wait">A run is {overdueBy(wf.nextRunAt)} overdue. The server was asleep or its worker is not running.</p>}
          {wf.description && <p className="ws-small ws-muted ws-break">{wf.description}</p>}
          <p className="ws-small ws-muted flex flex-wrap gap-x-3">
            <span>{wf.steps.length} step{wf.steps.length === 1 ? '' : 's'}</span>
            <span>Retries: {wf.retryPolicy.maxAttempts}x {wf.retryPolicy.backoffType}</span>
            <span>{wf.lastRunAt ? `Last run ${ago(wf.lastRunAt)}` : 'Never run'}</span>
          </p>
        </div>
        <Tag tone={status === 'active' ? 'ok' : status === 'paused' ? 'wait' : undefined}>{status === 'active' ? 'Active' : status === 'paused' ? 'Paused' : 'Disabled'}</Tag>
        <div className="ws-row">
          <button type="button" className="ws-btn ws-btn-sm ws-btn-pri" disabled={blocked} onClick={() => void runNow(wf)}>{runningId === wf.id ? 'Running…' : 'Run'}</button>
          <button type="button" className="ws-btn ws-btn-sm" onClick={() => editWorkflow(wf)} aria-label={'Edit ' + wf.name}>Edit</button>
          <MoreMenu label={`More actions for ${wf.name}`}>
            <button type="button" className="ws-btn ws-btn-sm" aria-expanded={isRunsOpen} onClick={() => void toggleRuns(wf.id)}>History</button>
            <button type="button" className="ws-btn ws-btn-sm" disabled={blocked} onClick={() => { setManualPayload(JSON.stringify(wf.triggerType === 'manual' ? { note: 'Manual run from ActionBridge UI' } : sampleFor(wf.triggerType))); setRunPayloadId(runPayloadId === wf.id ? null : wf.id); }}>Run with custom data</button>
            <button type="button" className="ws-btn ws-btn-sm" onClick={() => editWorkflow(wf, true)} aria-label={'Duplicate ' + wf.name}>Duplicate</button>
            <button type="button" className="ws-btn ws-btn-sm" onClick={() => togglePaused(wf)}>{wf.paused ? 'Resume' : 'Pause'}</button>
            <button type="button" className="ws-btn ws-btn-sm ws-btn-bad" onClick={() => void deleteWorkflow(wf.id, wf.name)} aria-label={`Delete ${wf.name}`}>Delete</button>
          </MoreMenu>
        </div>

        {runPayloadId === wf.id && (
          <section aria-label="Manual run payload" className="ws-stack w-full !gap-2 border-t border-[var(--ab-border)] pt-3">
            <label className="ws-field">Trigger payload<textarea className="ws-input ws-mono" aria-label="Trigger payload" rows={4} value={manualPayload} onChange={(e) => setManualPayload(e.target.value)} /></label>
            <p className="ws-small ws-muted">This is a real run, not a test. The JSON above becomes the trigger data.</p>
            <div className="ws-row">
              <button type="button" className="ws-btn ws-btn-pri ws-btn-sm" onClick={() => runCustom(wf)} disabled={runningId !== null}>Run with this data</button>
              <button type="button" className="ws-btn ws-btn-sm" onClick={() => setRunPayloadId(null)}>Close</button>
            </div>
          </section>
        )}
        {wf.triggerType === 'webhook_incoming' && <IncomingWebhookSetup workflowId={wf.id} createdAt={typeof wf.triggerConfig.hookCreatedAt === 'string' ? wf.triggerConfig.hookCreatedAt : null} onChanged={() => void loadWorkflows().catch(() => setListLoadFailed(true))} />}
        {wf.triggerType === 'webhook_github' && <GitHubWebhookSetup workflowId={wf.id} registeredMode={wf.triggerConfig.sourceMode === 'registered'} />}
        {isRunsOpen && history(wf)}
      </article>
    );
  };

  const starters = templates.length > 0 && (
    <section className="ws-stack !gap-3" aria-label="Ready-made automations">
      <div className="ws-between">
        <h2>Ready-made</h2>
        {templates.length > 2 && <button type="button" className="ws-link ws-small" onClick={() => setExpandedTemplates((v) => !v)}>{expandedTemplates ? 'Show fewer' : `View all ${templates.length}`}</button>}
      </div>
      <div className="ws-two !gap-3">
        {templates.slice(0, expandedTemplates ? templates.length : 2).map((tpl) => (
          <div key={tpl.key} className="ws-card ws-pad ws-between !flex-nowrap">
            <div className="min-w-0">
              <h3>{tpl.name}</h3>
              <p className="ws-small ws-muted">{tpl.description}</p>
            </div>
            <button type="button" className="ws-btn ws-btn-sm shrink-0" onClick={() => loadTemplateIntoBuilder(tpl)}>Use this<span className="sr-only">: {tpl.name}</span></button>
          </div>
        ))}
      </div>
    </section>
  );

  return (
    <div className="ws-page">
      <PageHeader title="Automations" intro="When something happens, do something.">
        {!showBuilder && <button type="button" className="ws-btn ws-btn-pri" onClick={openNewWorkflow}>New automation</button>}
      </PageHeader>

      {showBuilder ? builder : <>
        {message && <div role="status" className="ws-notice" data-tone="ok">{message}</div>}
        {error && <div role="alert" className="ws-notice" data-tone="deny">{error}</div>}
        {templateLoadFailed && <p role="status" className="ws-notice">Ready-made automations are unavailable right now. <button type="button" className="ws-btn ws-btn-sm" onClick={() => void loadTemplates()}>Retry templates</button></p>}

        <section aria-label="Your automations" className="ws-card">
          <div className="ws-card-head">
            <div><h2>Your automations</h2><p>{loading ? 'Loading…' : listLoadFailed ? 'List may be out of date' : `${visibleWorkflows.length} of ${counts.all}`}</p></div>
            <div className="ws-row">
              <input className="ws-input !w-56 max-w-full" type="search" aria-label="Search automations" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
              <div className="ws-seg" role="group" aria-label="Filter automation status">
                {(['all', 'active', 'paused', 'disabled'] as const).map((value) => <button key={value} type="button" aria-pressed={statusFilter === value} onClick={() => setStatusFilter(value)}>{value[0]?.toUpperCase() + value.slice(1)} <span>{loading ? '—' : counts[value]}</span></button>)}
              </div>
              <button type="button" className="ws-btn ws-btn-sm" disabled={loading || listRefreshing} onClick={() => void refreshList()}>{listRefreshing ? 'Refreshing…' : 'Refresh'}</button>
            </div>
          </div>
          {loading ? <div className="ws-pad"><PageSkeleton rows={3} /></div>
            : listLoadFailed && workflows.length === 0 ? <div className="ws-empty" role="status"><p>Your automations could not be loaded. Use Refresh to retry.</p></div>
            : workflows.length === 0 ? <div className="ws-empty"><h3>No automations yet</h3><p>Start from a ready-made one, or build your own in a few choices.</p><button type="button" className="ws-btn" onClick={openNewWorkflow}>Build an automation</button></div>
            : visibleWorkflows.length === 0 ? <div className="ws-empty"><h3>No matching automations</h3><p>Try a different search or status.</p><button type="button" className="ws-btn" onClick={() => { setQuery(''); setStatusFilter('all'); }}>Clear filters</button></div>
            : <div className="ws-list">{visibleWorkflows.map(row)}</div>}
        </section>
        {starters}
      </>}
    </div>
  );
}
