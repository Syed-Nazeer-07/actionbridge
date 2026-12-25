'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useConfirm } from '@/components/app/ConfirmProvider';
import { AppIcon, PageHeader, Tag, actionLabel, type Tone } from '@/components/app/ui';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { PageSkeleton } from '@/components/Skeleton';
import { useToast } from '@/components/ToastProvider';
import { ApiClientError, apiFetch } from '@/lib/api';
import { providerName } from '@/lib/provider-directory';

interface ApprovalItem {
  id: string;
  provider: string;
  toolName: string;
  riskLevel: string;
  summary: string;
  argumentsPreview: Record<string, unknown>;
  status: string;
  requestedBySource: string;
  expiresAt: string;
  createdAt: string;
}

interface WorkflowApprovalItem {
  decidedAt?:string;stepStatus?:string;id:string;runId:string;workflowId:string;workflowName:string;stepId:string;
  summary:string|null;argumentsPreview:Record<string,unknown>;expiresAt:string;
}

const STATUS_OPTIONS = ['pending', 'approved', 'consumed', 'denied', 'expired', 'all', 'history'] as const;

const FILTER_LABELS: Record<(typeof STATUS_OPTIONS)[number], string> = {
  pending: 'Waiting', approved: 'Approved', consumed: 'Used', denied: 'Rejected', expired: 'Expired', all: 'All', history: 'Workflow history',
};

const STATUS_TONE: Record<string, Tone | undefined> = { pending: 'wait', approved: 'ok', consumed: 'ok', denied: 'deny' };

// The redacted preview as readable rows. Structured values stay as JSON.
function Fields({ value }: { value: Record<string, unknown> }) {
  const entries = Object.entries(value ?? {});
  if (!entries.length) return <p className="ws-muted ws-small">This request has no arguments.</p>;
  return (
    <dl className="ws-kv">
      {entries.map(([key, item]) => (
        <div key={key} className="contents"><dt>{key}</dt><dd>{typeof item === 'string' ? item : JSON.stringify(item, null, 2)}</dd></div>
      ))}
    </dl>
  );
}

function formatTimeRemaining(expiresAt: string, nowMs: number): { label: string; urgent: boolean } {
  const diffSec = Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000);
  if (diffSec <= 0) return { label: 'Expired', urgent: true };
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return { label: `${hrs}h ${mins % 60}m left`, urgent: false };
  }
  if (mins > 0) {
    return { label: `${mins}m ${secs}s left`, urgent: mins < 3 };
  }
  return { label: `${secs}s left`, urgent: true };
}

type PageCursor = { actionCursor: string; workflowCursor: string };
export default function ApprovalsPage() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('pending');
  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<ApprovalItem[]>(`approvals:${statusFilter}`);
  const [result, setResult] = useState<{ status: string; approvals: ApprovalItem[]; workflowApprovals:WorkflowApprovalItem[]; next?: PageCursor | null } | null>(null);
  const currentApprovals = result?.status === statusFilter ? result.approvals : snapshot;
  const approvals = currentApprovals ?? [];
  const workflowApprovals = result?.status===statusFilter ? result.workflowApprovals : [];
  const showWorkflowApprovals=statusFilter==='pending'||statusFilter==='all';
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [reviewed, setReviewed] = useState<Record<string, boolean>>({});
  const decisionPending = useRef(false);
  const request = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const visible = approvals.filter((item) => [item.toolName, item.provider, item.summary, item.id].some((value) => value.toLowerCase().includes(query.trim().toLowerCase())));

  const visibleWorkflow = workflowApprovals.filter(item=>[item.workflowName,item.stepId,item.runId,item.summary??''].some(value=>value.toLowerCase().includes(query.trim().toLowerCase())));

  const loadApprovals = useCallback(async (isRefresh = false, cursor?: PageCursor) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setRefreshing(isRefresh);
    setLoading(!isRefresh);
    setError(null);
    try {
      const params = new URLSearchParams({ status: statusFilter, ...cursor });
      if (query.trim()) params.set('q',query.trim());
      const res = await apiFetch<{ approvals: ApprovalItem[]; workflowApprovals:WorkflowApprovalItem[]; next?: PageCursor | null }>(
        `/api/approvals?${params}`, { signal: controller.signal }
      );
      if (!controller.signal.aborted) {
        setResult(previous => ({
          status: statusFilter, next: res.next,
          approvals: [...(cursor ? previous?.approvals ?? [] : []), ...res.approvals],
          workflowApprovals: [...(cursor ? previous?.workflowApprovals ?? [] : []), ...(res.workflowApprovals ?? [])],
        }));
        if (!cursor && !query.trim())
        saveSnapshot(res.approvals);
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof ApiClientError ? err.message : 'Unable to load approvals.');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [saveSnapshot, statusFilter, query]);

  useEffect(() => {
    const timer = setTimeout(() => void loadApprovals(), query ? 250 : 0);
    return () => { clearTimeout(timer); request.current?.abort(); };
  }, [loadApprovals]);

  const hasPending = useMemo(() => workflowApprovals.length>0 || approvals.some((a) => a.status === 'pending' || a.status === 'approved'), [approvals,workflowApprovals]);

  useEffect(() => {
    if (!hasPending) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 5000);
    return () => clearInterval(id);
  }, [hasPending]);

  const decide = async (item: ApprovalItem, decision: 'approve' | 'deny') => {
    if (decisionPending.current || loading || refreshing || error || result?.status !== statusFilter || Date.parse(item.expiresAt) <= Date.now()) return;
    if (decision === 'approve' && (item.status !== 'pending' || !reviewed[item.id])) return;
    if (decision === 'deny') {
      const unused = item.status === 'approved';
      if (!(await confirm({
        title: unused ? 'Revoke this approval?' : 'Reject this request?',
        body: unused ? 'Revoke this unused approval?' : 'Reject this action request?',
        action: unused ? 'Revoke' : 'Reject', cancel: 'Go back', danger: true,
      }))) return;
      if (decisionPending.current || Date.parse(item.expiresAt) <= Date.now()) return;
    }
    const { id } = item;
    decisionPending.current = true;
    setError(null);
    setDecidingId(id);
    try {
      await apiFetch(`/api/approvals/${id}/${decision}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast.success(decision === 'approve' ? 'Action approved once. The client must still execute it.' : 'Approval denied or revoked.');
      await loadApprovals(true);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to update approval.';
      await loadApprovals(true);
      setError(msg);
      toast.error(msg);
    } finally {
      decisionPending.current = false;
      setDecidingId(null);
    }
  };

  const decideWorkflow = async(item:WorkflowApprovalItem,decision:'approve'|'deny') => {
    if(decisionPending.current||loading||refreshing||error||result?.status!==statusFilter||Date.parse(item.expiresAt)<=Date.now())return;
    if(decision==='approve'&&!reviewed[item.id])return;
    if(decision==='deny'){
      if(!(await confirm({title:'Decline and stop the run?',body:'Decline this write and stop remaining workflow steps? Previously completed actions are not undone.',action:'Decline and stop',cancel:'Go back',danger:true})))return;
      if(decisionPending.current||Date.parse(item.expiresAt)<=Date.now())return;
    }
    decisionPending.current=true;setDecidingId(item.id);setError(null);
    try {
      const {run}=await apiFetch<{run:{status:string;errorMessage?:string|null}}>(`/api/workflows/${item.workflowId}/runs/${item.runId}/approval`,{method:'POST',body:JSON.stringify({stepId:item.stepId,decision})});
      if(decision==='approve'&&run.status==='failed')toast.error(run.errorMessage??'Run stopped without completing the approved write.');
      else if(decision==='approve')toast.success('Approval recorded. The workflow can resume.');
      else toast.success('Workflow stopped.');
      await loadApprovals(true);
    }catch(err){
      const message=err instanceof ApiClientError?err.message:'Unable to update workflow approval.';
      await loadApprovals(true);setError(message);toast.error(message);
    }finally{decisionPending.current=false;setDecidingId(null);}
  };

  const copyArguments = async (item: ApprovalItem) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(item.argumentsPreview, null, 2));
      setCopiedId(item.id);
      toast.success('Arguments preview copied.');
      setTimeout(() => setCopiedId(null), 1500);
    } catch { toast.error('Clipboard unavailable. Select and copy the preview manually.'); }
  };

  const workflowRows = showWorkflowApprovals ? visibleWorkflow : [];
  const actionRows = statusFilter === 'history' || (error && !currentApprovals) ? [] : visible;
  const allIds = [...workflowRows.map((item) => item.id), ...actionRows.map((item) => item.id)];
  const activeId = selectedId && allIds.includes(selectedId) ? selectedId : allIds[0];
  const activeWorkflow = workflowRows.find((item) => item.id === activeId);
  const active = actionRows.find((item) => item.id === activeId);

  const workflowDetail = (item: WorkflowApprovalItem) => {
    const countdown = formatTimeRemaining(item.expiresAt, nowMs);
    const unavailable = decidingId !== null || loading || refreshing || error !== null || result?.status !== statusFilter || Date.parse(item.expiresAt) <= nowMs;
    return (
      <article key={item.id} className="ws-card ws-pad ws-stack">
        <div className="ws-between"><h2>Approve a write in {item.workflowName}</h2><Tag tone="wait">{countdown.label}</Tag></div>
        <p className="ws-muted ws-break">{item.summary ?? 'Review this resolved write before resuming.'}</p>
        <Fields value={item.argumentsPreview} />
        <p className="ws-small ws-muted">Step {item.stepId}, run {item.runId.slice(0, 8)}. Arguments are redacted.</p>
        <label className="ws-check"><input type="checkbox" checked={reviewed[item.id] ?? false} onChange={(event) => setReviewed((prev) => ({ ...prev, [item.id]: event.target.checked }))} />I reviewed the action and authorize this exact write once. Approval resumes the workflow; declining stops remaining steps without undoing earlier actions.</label>
        <div className="ws-row">
          <button type="button" className="ws-btn ws-btn-pri" disabled={unavailable || !reviewed[item.id]} onClick={() => void decideWorkflow(item, 'approve')}>Approve and resume</button>
          <button type="button" className="ws-btn ws-btn-bad" disabled={unavailable} onClick={() => void decideWorkflow(item, 'deny')}>Decline and stop</button>
        </div>
      </article>
    );
  };

  const actionDetail = (item: ApprovalItem) => {
    const open = item.status === 'pending' || item.status === 'approved';
    const countdown = open ? formatTimeRemaining(item.expiresAt, nowMs) : null;
    const busy = decidingId !== null || loading || refreshing || error !== null || result?.status !== statusFilter;
    const expired = new Date(item.expiresAt).getTime() <= nowMs;
    return (
      <article key={item.id} className="ws-card ws-pad ws-stack" aria-label={item.toolName}>
        <div className="ws-between">
          <h2>{actionLabel(item.toolName)} in {providerName(item.provider)}</h2>
          <div className="ws-row">
            <Tag tone={STATUS_TONE[item.status]}>{item.status === 'denied' ? 'Rejected' : countdown?.label === 'Expired' ? 'Expired' : FILTER_LABELS[item.status as keyof typeof FILTER_LABELS] ?? item.status}</Tag>
            {countdown && countdown.label !== 'Expired' && <Tag tone={countdown.urgent ? 'deny' : undefined}>{countdown.label}</Tag>}
          </div>
        </div>
        <p className="ws-break">{item.summary}</p>
        <Fields value={item.argumentsPreview} />
        <details className="ws-small">
          <summary className="font-semibold">Request details and raw preview</summary>
          <dl className="ws-kv mt-3">
            <dt>Action</dt><dd><code>{item.toolName}</code> ({item.riskLevel})</dd>
            <dt>Came from</dt><dd>{item.requestedBySource}</dd>
            <dt>Created</dt><dd><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time></dd>
            <dt>Expires</dt><dd><time dateTime={item.expiresAt}>{new Date(item.expiresAt).toLocaleString()}</time></dd>
            <dt>Request ID</dt><dd><code>{item.id}</code></dd>
          </dl>
          <pre className="ws-code mt-2" tabIndex={0} aria-label="Redacted arguments preview">{JSON.stringify(item.argumentsPreview, null, 2)}</pre>
          <button type="button" className="ws-btn ws-btn-sm mt-2" onClick={() => copyArguments(item)}>{copiedId === item.id ? 'Copied' : 'Copy JSON'}</button>
        </details>
        {item.status === 'pending' && !expired && (
          <>
            <p className="ws-small ws-muted">Approving lets the client send this exact request once more. Nothing changes until it does.</p>
            <label className="ws-check"><input type="checkbox" checked={reviewed[item.id] ?? false} onChange={(event) => setReviewed((prev) => ({ ...prev, [item.id]: event.target.checked }))} />I reviewed the request, including any redacted details in the original client, and authorize this exact action once.</label>
          </>
        )}
        {open && (
          <div className="ws-row">
            {item.status === 'pending' && <button type="button" className="ws-btn ws-btn-pri" disabled={busy || expired || !reviewed[item.id]} onClick={() => decide(item, 'approve')}>Approve Once</button>}
            <button type="button" className="ws-btn ws-btn-bad" disabled={busy || expired} onClick={() => decide(item, 'deny')}>{item.status === 'approved' ? 'Revoke unused approval' : 'Reject'}</button>
          </div>
        )}
      </article>
    );
  };

  return (
    <div className="ws-page">
      <PageHeader title="Approvals" intro="Anything your AI wants to change waits here. An approved client request still has to be sent again; an approved workflow resumes.">
        <button type="button" className="ws-btn" onClick={() => void loadApprovals(true)} disabled={loading || refreshing || decidingId !== null}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>
      </PageHeader>

      {error && <div role="alert" className="ws-notice" data-tone="deny">{error}</div>}

      <div className="ws-row">
        <div className="ws-seg" role="group" aria-label="Show approvals">
          {STATUS_OPTIONS.map((s) => <button key={s} type="button" aria-pressed={statusFilter === s} disabled={decidingId !== null} onClick={() => setStatusFilter(s)}>{FILTER_LABELS[s]}</button>)}
        </div>
        <input className="ws-input ws-grow !w-auto" type="search" aria-label="Search approvals" maxLength={160} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by action, workflow or request ID" />
        {result?.status === statusFilter && result.next && <button type="button" className="ws-btn" disabled={loading || refreshing} onClick={() => void loadApprovals(true, result.next ?? undefined)}>Load more</button>}
      </div>

      {statusFilter === 'history' ? (
        <section className="ws-card">
          <div className="ws-card-head"><h2>Workflow decisions</h2></div>
          {!loading && !error && !visibleWorkflow.length && <p className="ws-pad ws-muted border-t border-[var(--ab-border)]">No matching workflow decisions.</p>}
          <div className="ws-list">
            {visibleWorkflow.map((item) => (
              <article key={item.id}>
                <div className="ws-grow">
                  <strong>{item.workflowName} · {item.stepId}</strong>
                  <p className="ws-small ws-muted">{item.stepStatus === 'approval_denied' ? 'Denied' : item.stepStatus === 'approval_expired' ? 'Expired' : 'Approved'} · {item.decidedAt && new Date(item.decidedAt).toLocaleString()}</p>
                  <p className="ws-small ws-break">{item.summary}</p>
                </div>
                <a className="ws-btn ws-btn-sm" href={`/workflows?workflow=${item.workflowId}&run=${item.runId}`}>View run</a>
              </article>
            ))}
          </div>
        </section>
      ) : loading && !currentApprovals ? (
        <PageSkeleton rows={3} />
      ) : allIds.length === 0 ? (
        !(error && !currentApprovals) && (
          <div className="ws-card ws-empty">
            <h2>{query.trim() ? 'No matching approvals' : statusFilter === 'pending' ? 'Nothing to review' : 'No approvals here'}</h2>
            <p>When an AI client or automation asks to write something, you see exactly what it wants to send.</p>
            <a className="ws-btn" href="/mcp">Check your rules</a>
          </div>
        )
      ) : (
        <div className="ws-split">
          <div className="ws-stack">
            {workflowRows.length > 0 && (
              <section className="ws-card">
                <div className="ws-card-head"><h2>Paused workflow writes</h2></div>
                <div className="ws-list">
                  {workflowRows.map((item) => (
                    <button key={item.id} type="button" aria-current={item.id === activeId} onClick={() => setSelectedId(item.id)}>
                      <span className="ws-grow"><strong>{item.workflowName}</strong><span className="block ws-small ws-muted">{formatTimeRemaining(item.expiresAt, nowMs).label}</span></span>
                    </button>
                  ))}
                </div>
              </section>
            )}
            {actionRows.length > 0 && (
              <section className="ws-card">
                <div className="ws-card-head"><h2>Client requests</h2></div>
                <div className="ws-list">
                  {actionRows.map((item) => (
                    <button key={item.id} type="button" aria-current={item.id === activeId} onClick={() => setSelectedId(item.id)}>
                      <AppIcon provider={item.provider} size={30} />
                      <span className="ws-grow"><strong>{actionLabel(item.toolName)}</strong><span className="block ws-small ws-muted">{providerName(item.provider)}, {new Date(item.createdAt).toLocaleTimeString()}</span></span>
                      <Tag tone={STATUS_TONE[item.status]}>{FILTER_LABELS[item.status as keyof typeof FILTER_LABELS] ?? item.status}</Tag>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
          {activeWorkflow ? workflowDetail(activeWorkflow) : active ? actionDetail(active) : null}
        </div>
      )}
    </div>
  );
}
