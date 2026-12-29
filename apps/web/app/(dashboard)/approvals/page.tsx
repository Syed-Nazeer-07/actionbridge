'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActionApprovalCard,
  WorkflowApprovalCard,
  executionBadgeMeta,
  formatTimeRemaining,
  type ApprovalItem,
  type WorkflowApprovalItem,
} from '@/components/app/ApprovalCardDetails';
import { useConfirm } from '@/components/app/ConfirmProvider';
import { AppIcon, PageHeader, Tag, actionLabel } from '@/components/app/ui';
import { useWorkspaceRuntime, useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { PageSkeleton } from '@/components/Skeleton';
import { useToast } from '@/components/ToastProvider';
import { ApiClientError, apiFetch } from '@/lib/api';
import { providerName } from '@/lib/provider-directory';

const STATUS_OPTIONS = ['pending', 'approved', 'consumed', 'denied', 'expired', 'all', 'history'] as const;

const FILTER_LABELS: Record<(typeof STATUS_OPTIONS)[number], string> = {
  pending: 'Waiting',
  approved: 'Approved (awaiting retry)',
  consumed: 'Executed',
  denied: 'Rejected',
  expired: 'Expired',
  all: 'All',
  history: 'History',
};

type PageCursor = { actionCursor: string; workflowCursor: string };
type DeepLinkedApproval =
  | { kind: 'action'; approval: ApprovalItem }
  | { kind: 'workflow'; workflowApproval: WorkflowApprovalItem };

function ApprovalsContent() {
  const searchParams = useSearchParams();
  const requestedId = searchParams.get('request')?.trim() || null;

  const { toast } = useToast();
  const confirm = useConfirm();
  const { refresh: refreshWorkspaceStatus } = useWorkspaceRuntime();
  const [selectedId, setSelectedId] = useState<string | null>(requestedId);
  const [statusFilter, setStatusFilter] = useState<string>('pending');
  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<ApprovalItem[]>(`approvals:${statusFilter}`);
  const [result, setResult] = useState<{
    status: string;
    approvals: ApprovalItem[];
    workflowApprovals: WorkflowApprovalItem[];
    next?: PageCursor | null;
  } | null>(null);
  const [deepLinked, setDeepLinked] = useState<DeepLinkedApproval | null>(null);
  const [deepLinkError, setDeepLinkError] = useState<string | null>(null);

  const currentApprovals = result?.status === statusFilter ? result.approvals : snapshot;
  const approvals = currentApprovals ?? [];
  const workflowApprovals = result?.status === statusFilter ? result.workflowApprovals : [];
  const showWorkflowApprovals = statusFilter === 'pending' || statusFilter === 'all';

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [reviewed, setReviewed] = useState<Record<string, boolean>>({});
  const decisionPending = useRef(false);
  const request = useRef<AbortController | null>(null);
  const lastDigestRef = useRef<string | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (requestedId) setSelectedId(requestedId);
  }, [requestedId]);

  const visible = approvals.filter((item) =>
    [
      item.toolName,
      item.provider,
      item.summary,
      item.id,
      item.destination ?? '',
      item.client?.name ?? '',
    ].some((value) => value.toLowerCase().includes(query.trim().toLowerCase()))
  );

  const visibleWorkflow = workflowApprovals.filter((item) =>
    [item.workflowName, item.stepId, item.runId, item.summary ?? '', item.id].some((value) =>
      value.toLowerCase().includes(query.trim().toLowerCase())
    )
  );

  const fetchDeepLinked = useCallback(async (id: string, signal?: AbortSignal) => {
    try {
      setDeepLinkError(null);
      const data = await apiFetch<DeepLinkedApproval>(`/api/approvals/${encodeURIComponent(id)}`, {
        signal,
      });
      if (!signal?.aborted) setDeepLinked(data);
    } catch (err) {
      if (!signal?.aborted) {
        setDeepLinked(null);
        setDeepLinkError(err instanceof ApiClientError ? err.message : 'Unable to load requested approval.');
      }
    }
  }, []);

  useEffect(() => {
    if (!requestedId) {
      setDeepLinked(null);
      setDeepLinkError(null);
      return;
    }
    const controller = new AbortController();
    void fetchDeepLinked(requestedId, controller.signal);
    return () => controller.abort();
  }, [fetchDeepLinked, requestedId]);

  const loadApprovals = useCallback(
    async (isRefresh = false, cursor?: PageCursor, silent = false) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      if (!silent) {
        setRefreshing(isRefresh);
        setLoading(!isRefresh);
        setError(null);
      }
      try {
        const params = new URLSearchParams({ status: statusFilter, ...cursor });
        if (query.trim()) params.set('q', query.trim());
        if (!cursor && !query.trim() && !silent) {
          void apiFetch<{ digest: string }>('/api/approvals/live', { signal: controller.signal })
            .then((live) => {
              if (!controller.signal.aborted && live?.digest) {
                lastDigestRef.current = live.digest;
              }
            })
            .catch(() => undefined);
        }
        const res = await apiFetch<{
          approvals: ApprovalItem[];
          workflowApprovals: WorkflowApprovalItem[];
          next?: PageCursor | null;
        }>(`/api/approvals?${params}`, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setResult((previous) => ({
            status: statusFilter,
            next: res.next,
            approvals: [...(cursor ? previous?.approvals ?? [] : []), ...res.approvals],
            workflowApprovals: [...(cursor ? previous?.workflowApprovals ?? [] : []), ...(res.workflowApprovals ?? [])],
          }));
          if (!cursor && !query.trim()) saveSnapshot(res.approvals);
        }
      } catch (err) {
        if (!controller.signal.aborted && !silent) {
          setError(err instanceof ApiClientError ? err.message : 'Unable to load approvals.');
        }
      } finally {
        if (!controller.signal.aborted && !silent) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [saveSnapshot, statusFilter, query]
  );

  useEffect(() => {
    const timer = setTimeout(() => void loadApprovals(), query ? 250 : 0);
    return () => {
      clearTimeout(timer);
      request.current?.abort();
    };
  }, [loadApprovals, query]);

  useEffect(() => {
    if (query.trim() || result?.next) return;
    let active = true;
    let polling = false;
    const poll = async () => {
      if (!active || polling || decisionPending.current || document.visibilityState !== 'visible') return;
      polling = true;
      try {
        const live = await apiFetch<{ digest: string }>('/api/approvals/live');
        if (!active || !live?.digest) return;
        if (lastDigestRef.current === null) {
          lastDigestRef.current = live.digest;
          return;
        }
        if (live.digest !== lastDigestRef.current) {
          lastDigestRef.current = live.digest;
          refreshWorkspaceStatus();
          void loadApprovals(true, undefined, true);
          if (requestedId) void fetchDeepLinked(requestedId);
        }
      } catch {
        // Ignore transient background poll errors; next interval retries cleanly.
      } finally {
        polling = false;
      }
    };
    const id = window.setInterval(() => {
      void poll();
    }, 1_500);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [fetchDeepLinked, loadApprovals, query, refreshWorkspaceStatus, requestedId, result?.next]);

  const deepAction = deepLinked?.kind === 'action' ? deepLinked.approval : null;
  const deepWorkflow = deepLinked?.kind === 'workflow' ? deepLinked.workflowApproval : null;

  const hasOpenApprovals = useMemo(() => {
    if (workflowApprovals.length > 0) return true;
    if (approvals.some((a) => a.status === 'pending' || a.status === 'approved')) return true;
    if (deepAction && (deepAction.status === 'pending' || deepAction.status === 'approved')) return true;
    return Boolean(deepWorkflow && !deepWorkflow.decidedAt);
  }, [approvals, deepAction, deepWorkflow, workflowApprovals.length]);

  const hasUrgent = useMemo(() => {
    const soon = nowMs + 120_000;
    return (
      approvals.some((a) => (a.status === 'pending' || a.status === 'approved') && Date.parse(a.expiresAt) <= soon) ||
      workflowApprovals.some((w) => Date.parse(w.expiresAt) <= soon)
    );
  }, [approvals, nowMs, workflowApprovals]);

  useEffect(() => {
    if (!hasOpenApprovals) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), hasUrgent ? 1_000 : 5_000);
    return () => clearInterval(id);
  }, [hasOpenApprovals, hasUrgent]);

  const selectRequest = (id: string) => {
    setSelectedId(id);
    if (requestedId && requestedId !== id) {
      setDeepLinked(null);
      setDeepLinkError(null);
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', '/approvals');
      }
    }
  };

  const clearDirectLink = () => {
    setDeepLinked(null);
    setDeepLinkError(null);
    setSelectedId(null);
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '/approvals');
    }
  };

  const copyValue = async (key: string, text: string, successMessage: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success(successMessage);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      toast.error('Clipboard unavailable. Select and copy the value manually.');
    }
  };

  const decide = async (item: ApprovalItem, decision: 'approve' | 'deny') => {
    const allowDeepDecision = Boolean(deepAction && deepAction.id === item.id);
    if (
      decisionPending.current ||
      loading ||
      refreshing ||
      error ||
      (!allowDeepDecision && result?.status !== statusFilter) ||
      Date.parse(item.expiresAt) <= Date.now()
    ) {
      return;
    }
    if (decision === 'approve' && (item.status !== 'pending' || !reviewed[item.id])) return;
    if (decision === 'deny') {
      const unused = item.status === 'approved';
      if (
        !(await confirm({
          title: unused ? 'Revoke this approval?' : 'Reject this request?',
          body: unused ? 'Revoke this unused approval? Pending client retries using this ID will fail.' : 'Reject this action request?',
          action: unused ? 'Revoke' : 'Reject',
          cancel: 'Go back',
          danger: true,
        }))
      ) {
        return;
      }
      if (decisionPending.current || Date.parse(item.expiresAt) <= Date.now()) return;
    }
    const { id } = item;
    decisionPending.current = true;
    setError(null);
    setDecidingId(id);
    try {
      const res = await apiFetch<{ approval: ApprovalItem }>(`/api/approvals/${id}/${decision}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (deepAction && deepAction.id === id) {
        setDeepLinked({ kind: 'action', approval: res.approval });
      }
      toast.success(
        decision === 'approve'
          ? 'Approved once. It is NOT executed yet — waiting for the client retry.'
          : item.status === 'approved'
            ? 'Unused approval revoked.'
            : 'Approval request rejected.'
      );
      refreshWorkspaceStatus(true);
      await loadApprovals(true);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to update approval.';
      await loadApprovals(true);
      if (requestedId) void fetchDeepLinked(requestedId);
      setError(msg);
      toast.error(msg);
    } finally {
      decisionPending.current = false;
      setDecidingId(null);
    }
  };

  const decideWorkflow = async (item: WorkflowApprovalItem, decision: 'approve' | 'deny') => {
    const allowDeepDecision = Boolean(deepWorkflow && deepWorkflow.id === item.id);
    if (
      decisionPending.current ||
      loading ||
      refreshing ||
      error ||
      (!allowDeepDecision && result?.status !== statusFilter) ||
      Date.parse(item.expiresAt) <= Date.now()
    ) {
      return;
    }
    if (decision === 'approve' && !reviewed[item.id]) return;
    if (decision === 'deny') {
      if (
        !(await confirm({
          title: 'Decline and stop the run?',
          body: 'Decline this write and stop remaining workflow steps? Previously completed actions are not undone.',
          action: 'Decline and stop',
          cancel: 'Go back',
          danger: true,
        }))
      ) {
        return;
      }
      if (decisionPending.current || Date.parse(item.expiresAt) <= Date.now()) return;
    }
    decisionPending.current = true;
    setDecidingId(item.id);
    setError(null);
    try {
      const { run } = await apiFetch<{ run: { status: string; errorMessage?: string | null } }>(
        `/api/workflows/${item.workflowId}/runs/${item.runId}/approval`,
        { method: 'POST', body: JSON.stringify({ stepId: item.stepId, decision }) }
      );
      if (decision === 'approve' && run.status === 'failed') {
        toast.error(run.errorMessage ?? 'Run stopped without completing the approved write.');
      } else if (decision === 'approve') {
        toast.success('Approval recorded. The workflow can resume.');
      } else {
        toast.success('Workflow stopped.');
      }
      refreshWorkspaceStatus(true);
      await loadApprovals(true);
      if (requestedId) void fetchDeepLinked(requestedId);
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : 'Unable to update workflow approval.';
      await loadApprovals(true);
      if (requestedId) void fetchDeepLinked(requestedId);
      setError(message);
      toast.error(message);
    } finally {
      decisionPending.current = false;
      setDecidingId(null);
    }
  };

  const workflowRows = showWorkflowApprovals ? visibleWorkflow : [];
  const actionRows = error && !currentApprovals ? [] : visible;
  const allIds = [...workflowRows.map((item) => item.id), ...actionRows.map((item) => item.id)];
  const activeId = selectedId && allIds.includes(selectedId) ? selectedId : allIds[0];

  const listWorkflow = workflowRows.find((item) => item.id === activeId);
  const listAction = actionRows.find((item) => item.id === activeId);

  // Prefer live list item when present, falling back to direct deep-linked lookup.
  const displayedWorkflow =
    (requestedId && workflowRows.find((w) => w.id === requestedId)) ??
    (requestedId && deepWorkflow?.id === requestedId ? deepWorkflow : undefined) ??
    (statusFilter !== 'history' ? listWorkflow : undefined);
  const displayedAction =
    (requestedId && actionRows.find((a) => a.id === requestedId)) ??
    (requestedId && deepAction?.id === requestedId ? deepAction : undefined) ??
    (!displayedWorkflow ? listAction : undefined);

  const showingExternalDeepLink = Boolean(
    requestedId &&
      ((deepAction && !actionRows.some((a) => a.id === requestedId)) ||
        (deepWorkflow && !workflowRows.some((w) => w.id === requestedId)))
  );

  const actionBusy = (item: ApprovalItem) =>
    decidingId !== null ||
    loading ||
    refreshing ||
    error !== null ||
    (!showingExternalDeepLink && result?.status !== statusFilter) ||
    new Date(item.expiresAt).getTime() <= nowMs;

  const workflowUnavailable = (item: WorkflowApprovalItem) =>
    decidingId !== null ||
    loading ||
    refreshing ||
    error !== null ||
    (!showingExternalDeepLink && result?.status !== statusFilter) ||
    Date.parse(item.expiresAt) <= nowMs;

  return (
    <div className="ws-page">
      <PageHeader
        title="Approvals"
        intro="Review exact operations before AI writes run. Approving a client request authorizes one retry by the client; approving a workflow write resumes execution."
      >
        <button
          type="button"
          className="ws-btn"
          onClick={() => {
            void loadApprovals(true);
            if (requestedId) void fetchDeepLinked(requestedId);
          }}
          disabled={loading || refreshing || decidingId !== null}
        >
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </PageHeader>

      {error && (
        <div role="alert" className="ws-notice" data-tone="deny">
          {error}
        </div>
      )}
      {deepLinkError && (
        <div role="alert" className="ws-notice" data-tone="deny">
          <span>{deepLinkError}</span>
          <button type="button" className="ws-btn ws-btn-sm" onClick={clearDirectLink}>
            Show queue
          </button>
        </div>
      )}
      {showingExternalDeepLink && (
        <div className="ws-notice" data-tone="ok">
          <span>
            Viewing direct request <code>{requestedId?.slice(0, 8)}…</code>
          </span>
          <button type="button" className="ws-btn ws-btn-sm" onClick={clearDirectLink}>
            Show queue
          </button>
        </div>
      )}

      <div className="ws-row">
        <div className="ws-seg" role="group" aria-label="Show approvals">
          {STATUS_OPTIONS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={statusFilter === s}
              disabled={decidingId !== null}
              onClick={() => {
                if (requestedId) clearDirectLink();
                setStatusFilter(s);
              }}
            >
              {FILTER_LABELS[s]}
            </button>
          ))}
        </div>
        <input
          className="ws-input ws-grow !w-auto"
          type="search"
          aria-label="Search approvals"
          maxLength={160}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by action, client, destination or request ID"
        />
        {result?.status === statusFilter && result.next && (
          <button
            type="button"
            className="ws-btn"
            disabled={loading || refreshing}
            onClick={() => void loadApprovals(true, result.next ?? undefined)}
          >
            Load more
          </button>
        )}
      </div>

      {statusFilter === 'history' ? (
        <div className="ws-stack">
          {displayedAction && showingExternalDeepLink && (
            <ActionApprovalCard
              item={displayedAction}
              nowMs={nowMs}
              reviewed={Boolean(reviewed[displayedAction.id])}
              busy={actionBusy(displayedAction)}
              copiedKey={copiedKey}
              onToggleReviewed={(checked) => setReviewed((prev) => ({ ...prev, [displayedAction.id]: checked }))}
              onDecide={(decision) => void decide(displayedAction, decision)}
              onCopy={(key, text, msg) => void copyValue(key, text, msg)}
            />
          )}

          <div className="ws-split">
            <div className="ws-stack">
              <section className="ws-card">
                <div className="ws-card-head">
                  <h2>Client approval history</h2>
                </div>
                {!loading && !error && !actionRows.length && (
                  <p className="ws-pad ws-muted border-t border-[var(--ab-border)]">No client approval decisions yet.</p>
                )}
                {actionRows.length > 0 && (
                  <div className="ws-list">
                    {actionRows.map((item) => {
                      const badge = executionBadgeMeta(item, Date.parse(item.expiresAt) <= nowMs);
                      return (
                        <button key={item.id} type="button" aria-current={item.id === activeId} onClick={() => selectRequest(item.id)}>
                          <AppIcon provider={item.provider} size={30} />
                          <span className="ws-grow">
                            <strong>{actionLabel(item.toolName)}</strong>
                            <span className="block ws-small ws-muted">
                              {item.client?.name ?? providerName(item.provider)} · {new Date(item.createdAt).toLocaleString()}
                            </span>
                          </span>
                          <Tag tone={badge.tone}>{badge.label}</Tag>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="ws-card">
                <div className="ws-card-head">
                  <h2>Workflow decisions</h2>
                </div>
                {!loading && !error && !visibleWorkflow.length && (
                  <p className="ws-pad ws-muted border-t border-[var(--ab-border)]">No matching workflow decisions.</p>
                )}
                <div className="ws-list">
                  {visibleWorkflow.map((item) => (
                    <article key={item.id}>
                      <div className="ws-grow">
                        <strong>
                          {item.workflowName} · {item.stepId}
                        </strong>
                        <p className="ws-small ws-muted">
                          {item.stepStatus === 'approval_denied' ? 'Denied' : item.stepStatus === 'approval_expired' ? 'Expired' : 'Approved'} ·{' '}
                          {item.decidedAt && new Date(item.decidedAt).toLocaleString()}
                        </p>
                        <p className="ws-small ws-break">{item.summary}</p>
                      </div>
                      <a className="ws-btn ws-btn-sm" href={`/workflows?workflow=${item.workflowId}&run=${item.runId}`}>
                        View run
                      </a>
                    </article>
                  ))}
                </div>
              </section>
            </div>

            {displayedAction && !showingExternalDeepLink ? (
              <ActionApprovalCard
                item={displayedAction}
                nowMs={nowMs}
                reviewed={Boolean(reviewed[displayedAction.id])}
                busy={actionBusy(displayedAction)}
                copiedKey={copiedKey}
                onToggleReviewed={(checked) => setReviewed((prev) => ({ ...prev, [displayedAction.id]: checked }))}
                onDecide={(decision) => void decide(displayedAction, decision)}
                onCopy={(key, text, msg) => void copyValue(key, text, msg)}
              />
            ) : null}
          </div>
        </div>
      ) : loading && !currentApprovals && !displayedAction && !displayedWorkflow ? (
        <PageSkeleton rows={3} />
      ) : allIds.length === 0 && !displayedAction && !displayedWorkflow ? (
        !(error && !currentApprovals) && (
          <div className="ws-card ws-empty">
            <h2>{query.trim() ? 'No matching approvals' : statusFilter === 'pending' ? 'Nothing to review' : 'No approvals here'}</h2>
            <p>When an AI client or automation asks to write something, you see the client, destination, permissions, and consequences here.</p>
            <a className="ws-btn" href="/mcp">
              Check your rules
            </a>
          </div>
        )
      ) : (
        <div className="ws-split">
          <div className="ws-stack">
            {workflowRows.length > 0 && (
              <section className="ws-card">
                <div className="ws-card-head">
                  <h2>Paused workflow writes</h2>
                </div>
                <div className="ws-list">
                  {workflowRows.map((item) => (
                    <button key={item.id} type="button" aria-current={item.id === activeId} onClick={() => selectRequest(item.id)}>
                      <span className="ws-grow">
                        <strong>{item.workflowName}</strong>
                        <span className="block ws-small ws-muted">
                          {formatTimeRemaining(item.expiresAt, nowMs).label}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}
            {actionRows.length > 0 && (
              <section className="ws-card">
                <div className="ws-card-head">
                  <h2>Client requests</h2>
                </div>
                <div className="ws-list">
                  {actionRows.map((item) => {
                    const badge = executionBadgeMeta(item, Date.parse(item.expiresAt) <= nowMs);
                    return (
                      <button key={item.id} type="button" aria-current={item.id === activeId} onClick={() => selectRequest(item.id)}>
                        <AppIcon provider={item.provider} size={30} />
                        <span className="ws-grow">
                          <strong>{actionLabel(item.toolName)}</strong>
                          <span className="block ws-small ws-muted">
                            {item.client?.name ?? providerName(item.provider)} · {item.destination ?? new Date(item.createdAt).toLocaleTimeString()}
                          </span>
                        </span>
                        <Tag tone={badge.tone}>{badge.label}</Tag>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
          </div>

          {displayedWorkflow ? (
            <WorkflowApprovalCard
              item={displayedWorkflow}
              nowMs={nowMs}
              reviewed={Boolean(reviewed[displayedWorkflow.id])}
              unavailable={workflowUnavailable(displayedWorkflow)}
              copiedKey={copiedKey}
              onToggleReviewed={(checked) => setReviewed((prev) => ({ ...prev, [displayedWorkflow.id]: checked }))}
              onDecide={(decision) => void decideWorkflow(displayedWorkflow, decision)}
              onCopy={(key, text, msg) => void copyValue(key, text, msg)}
            />
          ) : displayedAction ? (
            <ActionApprovalCard
              item={displayedAction}
              nowMs={nowMs}
              reviewed={Boolean(reviewed[displayedAction.id])}
              busy={actionBusy(displayedAction)}
              copiedKey={copiedKey}
              onToggleReviewed={(checked) => setReviewed((prev) => ({ ...prev, [displayedAction.id]: checked }))}
              onDecide={(decision) => void decide(displayedAction, decision)}
              onCopy={(key, text, msg) => void copyValue(key, text, msg)}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}

export default function ApprovalsPage() {
  return (
    <Suspense fallback={<PageSkeleton rows={3} />}>
      <ApprovalsContent />
    </Suspense>
  );
}
