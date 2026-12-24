'use client';

import { Check, Clock, Copy, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ProviderBadge } from '@/components/ProviderIcon';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { PageSkeleton } from '@/components/Skeleton';
import { useToast } from '@/components/ToastProvider';
import { ApiClientError, apiFetch } from '@/lib/api';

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

const STATUS_BADGE: Record<string, string> = {
  pending: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25',
  approved: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/25',
  consumed: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  denied: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25',
  expired: 'bg-zinc-500/15 text-zinc-600 dark:text-zinc-400 border-zinc-500/25',
};

const RISK_BADGE: Record<string, string> = {
  destructive: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  write: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  read: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
};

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
    if (decision === 'deny' && !window.confirm(
      item.status === 'approved' ? 'Revoke this unused approval?' : 'Reject this action request?'
    )) return;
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
    if(decision==='deny'&&!window.confirm('Decline this write and stop remaining workflow steps? Previously completed actions are not undone.'))return;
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

  return (
    <div className="ws-page space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Action Approvals</h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Review agent requests and paused workflow writes. Agent approval requires client execution; workflow approval resumes the run.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1 rounded-xl border border-zinc-200 bg-white p-1 text-xs shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
            {STATUS_OPTIONS.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={statusFilter === s}
                disabled={decidingId !== null}
                onClick={() => setStatusFilter(s)}
                className={`rounded-lg px-2.5 py-1.5 capitalize transition ${
                  statusFilter === s
                    ? 'bg-indigo-600 font-medium text-white shadow-xs'
                    : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
                }`}
              >
                {s === 'history' ? 'Workflow history' : s === 'denied' ? 'Rejected' : s}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadApprovals(true)}
            disabled={loading || refreshing || decidingId !== null}
            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-medium shadow-xs transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:bg-zinc-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
        >
          {error}
        </div>
      )}

      <section className="ab-panel flex flex-wrap items-center justify-between gap-3 p-4">
        <div><p className="ab-eyebrow">Review queue</p><p className="mt-1 text-sm font-semibold">{currentApprovals ? `${approvals.length + workflowApprovals.length} loaded · ${visible.length + visibleWorkflow.length} matching` : '—'}</p><p className="text-xs text-zinc-500">Search across all pages in the selected status.</p></div>
        <label className="w-full text-xs font-medium sm:w-72">Search approvals<input maxLength={160} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tool, workflow or request ID" className="mt-1 w-full rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700" /></label>
        {result?.status === statusFilter && result.next && <button type="button" disabled={loading || refreshing}
          onClick={() => void loadApprovals(true, result.next ?? undefined)} className="ab-btn-secondary">Load more approvals</button>}
      </section>
      {showWorkflowApprovals && visibleWorkflow.length>0 && <section className="space-y-3">
        <h2 className="text-base font-semibold">Paused workflow writes</h2>
        {visibleWorkflow.map(item=>{
          const countdown=formatTimeRemaining(item.expiresAt,nowMs);
          const unavailable=decidingId!==null||loading||refreshing||error!==null||result?.status!==statusFilter||Date.parse(item.expiresAt)<=nowMs;
          return <article key={item.id} className="ab-panel space-y-3 p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><p className="font-semibold">{item.workflowName}</p><p className="text-xs text-zinc-500">Step: {item.stepId} · Run {item.runId.slice(0,8)}</p></div>
              <span className="rounded-full bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-700 dark:text-amber-300">{countdown.label}</span>
            </div>
            <p className="text-sm">{item.summary??'Review this resolved write before resuming.'}</p>
            <details open className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800"><summary className="cursor-pointer text-xs font-semibold">Resolved arguments (redacted)</summary><pre className="mt-2 max-h-48 overflow-auto text-xs">{JSON.stringify(item.argumentsPreview,null,2)}</pre></details>
            <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={reviewed[item.id]??false} onChange={event=>setReviewed(prev=>({...prev,[item.id]:event.target.checked}))}/> I reviewed the action and authorize this exact write once. Approval resumes the workflow; declining stops remaining steps without undoing earlier actions.</label>
            <div className="flex flex-wrap gap-2"><button type="button" disabled={unavailable} onClick={()=>void decideWorkflow(item,'deny')} className="rounded-xl border border-zinc-300 px-3.5 py-2 text-xs font-medium disabled:opacity-50 dark:border-zinc-700">Decline and stop</button><button type="button" disabled={unavailable||!reviewed[item.id]} onClick={()=>void decideWorkflow(item,'approve')} className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">Approve and resume</button></div>
          </article>;
        })}
      </section>}
      {statusFilter==='history' && <section className="space-y-3">
        <h2 className="text-base font-semibold">Workflow decisions</h2>
        {!loading && !error && !visibleWorkflow.length && <p>No matching workflow decisions.</p>}
        {visibleWorkflow.map(item=><article className="ab-panel space-y-2 p-4" key={item.id}>
          <strong>{item.workflowName} · {item.stepId}</strong>
          <p>{item.stepStatus==='approval_denied' ? 'Denied' : item.stepStatus==='approval_expired' ? 'Expired' : 'Approved'} · {item.decidedAt && new Date(item.decidedAt).toLocaleString()}</p>
          <p>{item.summary}</p>
          <a className="underline" href={`/workflows?workflow=${item.workflowId}&run=${item.runId}`}>View run {item.runId}</a>
        </article>)}
      </section>}
      {showWorkflowApprovals && visibleWorkflow.length>0 && <h2 className="text-base font-semibold">Agent action requests</h2>}
      {loading && !currentApprovals ? (
        <PageSkeleton rows={3} />
      ) : statusFilter==='history' || (error && !currentApprovals) ? null : visible.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/80 p-12 text-center dark:border-zinc-800 dark:bg-zinc-900/40">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div className="mt-3 text-sm font-semibold">{query.trim() ? 'No matching approvals' : 'No ' + (statusFilter === 'all' ? '' : statusFilter + ' ') + 'agent approvals'}</div>
          <p className="mx-auto mt-1 max-w-md text-xs text-zinc-500 dark:text-zinc-400">
            Agent requests requiring approval appear here with a redacted argument preview. Review the original request if any details are hidden.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {visible.map((item) => {
            const countdown =
              item.status === 'pending' || item.status === 'approved' ? formatTimeRemaining(item.expiresAt, nowMs) : null;
            const isDeciding = decidingId !== null || loading || refreshing || error !== null || result?.status !== statusFilter;
            const expired = new Date(item.expiresAt).getTime() <= nowMs;
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs transition hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/60 dark:hover:border-zinc-700"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 basis-full space-y-2 md:flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <ProviderBadge provider={item.provider} size="sm" />
                      <span className="break-all font-mono text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {item.toolName}
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium capitalize ${
                          RISK_BADGE[item.riskLevel] ?? 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800'
                        }`}
                      >
                        {item.riskLevel}
                      </span>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] capitalize ${
                          STATUS_BADGE[item.status] ??
                          'border-zinc-200 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800'
                        }`}
                      >
                        {item.status === 'denied' ? 'Rejected' : countdown?.label === 'Expired' ? 'Expired' : item.status}
                      </span>
                      {countdown && (
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-medium ${
                            countdown.urgent
                              ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                              : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'
                          }`}
                        >
                          <Clock className="h-3 w-3" />
                          {countdown.label}
                        </span>
                      )}
                    </div>

                    <p className="text-sm text-zinc-700 dark:text-zinc-300">{item.summary}</p>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-zinc-500">
                      <span>ID: {item.id}</span>
                      <span>Source: {item.requestedBySource}</span>
                      <span>Created <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time></span>
                      <span>Expires <time dateTime={item.expiresAt}>{new Date(item.expiresAt).toLocaleString()}</time></span>
                    </div>
                  </div>

                  {(item.status === 'pending' || item.status === 'approved') && (
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={isDeciding || expired}
                        onClick={() => decide(item, 'deny')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3.5 py-2 text-xs font-medium text-rose-600 transition hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/30 dark:bg-zinc-950 dark:text-rose-400 dark:hover:bg-rose-500/10"
                      >
                        <X className="h-3.5 w-3.5" /> {item.status === 'approved' ? 'Revoke unused approval' : 'Reject'}
                      </button>
                      {item.status === 'pending' && <button
                        type="button"
                        disabled={isDeciding || expired || !reviewed[item.id]}
                        onClick={() => decide(item, 'approve')}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" /> Approve Once
                      </button>}
                    </div>
                  )}
                </div>

                <div className="mt-4 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
                  <div className="flex items-center justify-between border-b border-zinc-800/80 px-3.5 py-2 text-[11px] text-zinc-400">
                    <span className="font-mono">Redacted arguments preview</span>
                    <button
                      type="button"
                      onClick={() => copyArguments(item)}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-zinc-300 transition hover:bg-zinc-800 hover:text-white"
                    >
                      {copiedId === item.id ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" /> Copy JSON
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-zinc-200">
                    {JSON.stringify(item.argumentsPreview, null, 2)}
                  </pre>
                </div>
                {item.status === 'pending' && !expired && <label className="mt-3 flex items-start gap-2 text-xs text-zinc-600 dark:text-zinc-300"><input type="checkbox" checked={reviewed[item.id] ?? false} onChange={(event) => setReviewed((prev) => ({ ...prev, [item.id]: event.target.checked }))} /> I reviewed the request, including any redacted details in the original client, and authorize this exact action once.</label>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
