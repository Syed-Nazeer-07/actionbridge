'use client';

import { Check, Clock, Copy, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ProviderBadge } from '@/components/ProviderIcon';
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

const STATUS_OPTIONS = ['pending', 'approved', 'consumed', 'denied', 'expired', 'all'] as const;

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

export default function ApprovalsPage() {
  const { toast } = useToast();
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('pending');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadApprovals = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      const res = await apiFetch<{ approvals: ApprovalItem[] }>(
        `/api/approvals?status=${encodeURIComponent(statusFilter)}`
      );
      setApprovals(res.approvals);
    } finally {
      if (isRefresh) setRefreshing(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    setLoading(true);
    loadApprovals()
      .catch((err) =>
        setError(err instanceof ApiClientError ? err.message : 'Unable to load approvals.')
      )
      .finally(() => setLoading(false));
  }, [loadApprovals]);

  const hasPending = useMemo(() => approvals.some((a) => a.status === 'pending'), [approvals]);

  useEffect(() => {
    if (!hasPending) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 5000);
    return () => clearInterval(id);
  }, [hasPending]);

  const decide = async (id: string, decision: 'approve' | 'deny') => {
    setError(null);
    setDecidingId(id);
    try {
      await apiFetch(`/api/approvals/${id}/${decision}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast.success(decision === 'approve' ? 'Action approved once.' : 'Action request denied.');
      await loadApprovals();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to update approval.';
      setError(msg);
      toast.error(msg);
    } finally {
      setDecidingId(null);
    }
  };

  const copyArguments = (item: ApprovalItem) => {
    void navigator.clipboard?.writeText(JSON.stringify(item.argumentsPreview, null, 2));
    setCopiedId(item.id);
    toast.success('Arguments JSON copied.');
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Action Approvals</h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Sensitive write and destructive actions are cryptographically bound to exact SHA-256
            argument hashes and blocked until explicitly approved once.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1 rounded-xl border border-zinc-200 bg-white p-1 text-xs shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
            {STATUS_OPTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatusFilter(s)}
                className={`rounded-lg px-2.5 py-1.5 capitalize transition ${
                  statusFilter === s
                    ? 'bg-indigo-600 font-medium text-white shadow-xs'
                    : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
                }`}
              >
                {s}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadApprovals(true)}
            disabled={refreshing}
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

      {loading ? (
        <PageSkeleton rows={3} />
      ) : approvals.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/80 p-12 text-center dark:border-zinc-800 dark:bg-zinc-900/40">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div className="mt-3 text-sm font-semibold">No {statusFilter} approvals</div>
          <p className="mx-auto mt-1 max-w-md text-xs text-zinc-500 dark:text-zinc-400">
            When an MCP client or Tool Explorer requests a write operation, its exact arguments
            appear here for your explicit human sign-off.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {approvals.map((item) => {
            const countdown =
              item.status === 'pending' ? formatTimeRemaining(item.expiresAt, nowMs) : null;
            const isDeciding = decidingId === item.id;
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs transition hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/60 dark:hover:border-zinc-700"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <ProviderBadge provider={item.provider} size="sm" />
                      <span className="font-mono text-sm font-semibold text-zinc-900 dark:text-zinc-100">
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
                        {item.status}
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
                      <span>Created: {new Date(item.createdAt).toLocaleString()}</span>
                    </div>
                  </div>

                  {item.status === 'pending' && (
                    <div className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        disabled={isDeciding}
                        onClick={() => decide(item.id, 'deny')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3.5 py-2 text-xs font-medium text-rose-600 transition hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/30 dark:bg-zinc-950 dark:text-rose-400 dark:hover:bg-rose-500/10"
                      >
                        <X className="h-3.5 w-3.5" /> Deny
                      </button>
                      <button
                        type="button"
                        disabled={isDeciding}
                        onClick={() => decide(item.id, 'approve')}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" /> Approve Once
                      </button>
                    </div>
                  )}
                </div>

                <div className="mt-4 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
                  <div className="flex items-center justify-between border-b border-zinc-800/80 px-3.5 py-2 text-[11px] text-zinc-400">
                    <span className="font-mono">Bound Arguments Preview</span>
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
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
