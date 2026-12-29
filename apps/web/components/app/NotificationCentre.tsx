'use client';

import { AlertTriangle, Bell, CheckCheck, Clock, RefreshCcw, ShieldCheck, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Tag, actionLabel, ago, type Tone } from '@/components/app/ui';
import { useWorkspaceRuntime } from '@/components/WorkspaceSnapshots';
import { apiFetch, currentSessionBinding } from '@/lib/api';
import { providerName } from '@/lib/provider-directory';

interface AlertsResponse {
  worker: { status: string; ok: boolean; heartbeatAgeMs?: number | null };
  interrupted: Array<{ runId: string; workflowId: string; workflowName: string; errorMessage: string | null; createdAt: string }>;
  failed: Array<{ runId: string; workflowId: string; workflowName: string; errorMessage: string | null; createdAt: string }>;
  overdueSchedules: Array<{ workflowId: string; workflowName: string; nextRunAt: string | null }>;
  delayedRuns: Array<{ runId: string; workflowId: string; workflowName: string; schedulingDelayMs: number; createdAt: string }>;
  staleQueued: Array<{ runId: string; workflowId: string; workflowName: string; createdAt: string }>;
  expiringTokens?: Array<{ id: string; name: string; tokenPrefix: string; expiresAt: string; lastUsedAt: string | null }>;
}

interface PendingApprovalsResponse {
  approvals: Array<{ id: string; provider: string; toolName: string; summary: string; createdAt: string }>;
  workflowApprovals?: Array<{ id: string; workflowId: string; runId: string; workflowName: string; summary: string | null }>;
}

interface NotificationItem {
  id: string;
  kind: 'approval' | 'interrupted' | 'failed' | 'schedule' | 'token' | 'service';
  title: string;
  detail: string;
  href: string;
  tone: Tone;
  badge: string;
  dismissible: boolean;
}

const DISMISS_STORAGE_PREFIX = 'ab_notif_dismissed:';

function loadDismissedIds(csrf: string | null): Set<string> {
  if (typeof window === 'undefined' || !csrf) return new Set();
  try {
    const raw = window.sessionStorage.getItem(DISMISS_STORAGE_PREFIX + csrf);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((v): v is string => typeof v === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function saveDismissedIds(csrf: string | null, ids: Set<string>): void {
  if (typeof window === 'undefined' || !csrf) return;
  try {
    window.sessionStorage.setItem(DISMISS_STORAGE_PREFIX + csrf, JSON.stringify([...ids].slice(-100)));
  } catch {
    // Ignore storage quota/access errors.
  }
}

export function NotificationCentre() {
  const { status, services, refresh: refreshRuntime } = useWorkspaceRuntime();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<AlertsResponse | null>(null);
  const [pending, setPending] = useState<PendingApprovalsResponse | null>(null);
  const [dismissed, setDismissed] = useState<Set<string>>(() => loadDismissedIds(currentSessionBinding()));

  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const fetchController = useRef<AbortController | null>(null);

  const pendingApprovalsCount = status?.pendingApprovals ?? 0;

  const degradedServices = useMemo(() => {
    const list: Array<{ id: string; label: string; detail: string }> = [];
    if (!services) return list;
    if (!services.api.ok) list.push({ id: 'svc:api', label: 'API degraded', detail: 'Gateway requests may be experiencing elevated errors.' });
    if (!services.database.ok) list.push({ id: 'svc:database', label: 'Database unavailable', detail: `PostgreSQL (${services.database.dialect}) health check failed.` });
    if (!services.queue.ok) list.push({ id: 'svc:queue', label: 'Queue unavailable', detail: `Queue driver (${services.queue.driver}) is unreachable.` });
    if (!services.worker.ok) list.push({ id: 'svc:worker', label: `Automation worker ${services.worker.status}`, detail: 'Scheduled or background runs may pause until the worker recovers.' });
    return list;
  }, [services]);

  const loadNotifications = useCallback(async () => {
    fetchController.current?.abort();
    const controller = new AbortController();
    fetchController.current = controller;
    setLoading(true);
    setError(null);
    try {
      const [alertsRes, approvalsRes] = await Promise.all([
        apiFetch<AlertsResponse>('/api/workspace/alerts', { signal: controller.signal }),
        pendingApprovalsCount > 0
          ? apiFetch<PendingApprovalsResponse>('/api/approvals?status=pending', { signal: controller.signal })
          : Promise.resolve<PendingApprovalsResponse>({ approvals: [], workflowApprovals: [] }),
      ]);
      if (controller.signal.aborted) return;
      setAlerts(alertsRes);
      setPending(approvalsRes);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Unable to load notifications.');
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [pendingApprovalsCount]);

  useEffect(() => {
    if (!open) return;
    void loadNotifications();
    return () => fetchController.current?.abort();
  }, [open, loadNotifications]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const items = useMemo<NotificationItem[]>(() => {
    const list: NotificationItem[] = [];

    if (pending) {
      for (const a of pending.approvals) {
        list.push({
          id: `approval:${a.id}`,
          kind: 'approval',
          title: `${actionLabel(a.toolName)} in ${providerName(a.provider)}`,
          detail: a.summary,
          href: `/approvals?request=${encodeURIComponent(a.id)}`,
          tone: 'wait',
          badge: 'Approval',
          dismissible: false,
        });
      }
      for (const wf of pending.workflowApprovals ?? []) {
        list.push({
          id: `wf-approval:${wf.id}`,
          kind: 'approval',
          title: `${wf.workflowName} paused`,
          detail: wf.summary ?? 'Automation write awaiting your decision.',
          href: `/approvals?request=${encodeURIComponent(wf.id)}`,
          tone: 'wait',
          badge: 'Approval',
          dismissible: false,
        });
      }
    } else if (pendingApprovalsCount > 0) {
      list.push({
        id: 'approval:summary',
        kind: 'approval',
        title: `${pendingApprovalsCount} pending approval${pendingApprovalsCount === 1 ? '' : 's'}`,
        detail: 'Requests from your AI clients or automations are waiting for review.',
        href: '/approvals',
        tone: 'wait',
        badge: 'Approval',
        dismissible: false,
      });
    }

    for (const svc of degradedServices) {
      list.push({
        id: svc.id,
        kind: 'service',
        title: svc.label,
        detail: svc.detail,
        href: '/overview',
        tone: 'deny',
        badge: 'Health',
        dismissible: true,
      });
    }

    if (alerts) {
      for (const run of alerts.interrupted) {
        list.push({
          id: `interrupted:${run.runId}`,
          kind: 'interrupted',
          title: `${run.workflowName} interrupted`,
          detail: run.errorMessage ?? `Needs manual review (${ago(run.createdAt)}).`,
          href: `/workflows?workflow=${run.workflowId}&run=${run.runId}`,
          tone: 'wait',
          badge: 'Review',
          dismissible: true,
        });
      }
      for (const sched of alerts.overdueSchedules) {
        list.push({
          id: `overdue:${sched.workflowId}`,
          kind: 'schedule',
          title: `${sched.workflowName} overdue`,
          detail: sched.nextRunAt ? `Scheduled for ${ago(sched.nextRunAt)}.` : 'Scheduled run is overdue.',
          href: '/workflows',
          tone: 'wait',
          badge: 'Overdue',
          dismissible: true,
        });
      }
      for (const delayed of alerts.delayedRuns) {
        list.push({
          id: `delayed:${delayed.runId}`,
          kind: 'schedule',
          title: `${delayed.workflowName} ran late`,
          detail: `Delayed by ${Math.max(1, Math.round(delayed.schedulingDelayMs / 60_000))} min (${ago(delayed.createdAt)}).`,
          href: `/workflows?workflow=${delayed.workflowId}&run=${delayed.runId}`,
          tone: 'wait',
          badge: 'Delayed',
          dismissible: true,
        });
      }
      for (const stale of alerts.staleQueued) {
        list.push({
          id: `queued:${stale.runId}`,
          kind: 'schedule',
          title: `${stale.workflowName} waiting in queue`,
          detail: `Queued ${ago(stale.createdAt)} and not picked up yet.`,
          href: `/workflows?workflow=${stale.workflowId}&run=${stale.runId}`,
          tone: 'wait',
          badge: 'Queued',
          dismissible: true,
        });
      }
      for (const failed of alerts.failed) {
        list.push({
          id: `failed:${failed.runId}`,
          kind: 'failed',
          title: `${failed.workflowName} failed`,
          detail: failed.errorMessage ?? `Failed ${ago(failed.createdAt)}.`,
          href: `/workflows?workflow=${failed.workflowId}&run=${failed.runId}`,
          tone: 'deny',
          badge: 'Failed',
          dismissible: true,
        });
      }
      for (const tok of alerts.expiringTokens ?? []) {
        list.push({
          id: `token-expiring:${tok.id}`,
          kind: 'token',
          title: `${tok.name} expiring soon`,
          detail: `Expires ${ago(tok.expiresAt)} — rotate and reconnect your client.`,
          href: '/mcp',
          tone: 'wait',
          badge: 'Token',
          dismissible: true,
        });
      }
    }

    return list.filter((item) => !item.dismissible || !dismissed.has(item.id));
  }, [alerts, degradedServices, dismissed, pending, pendingApprovalsCount]);

  const badgeCount = useMemo(() => {
    if (alerts || pending) {
      return items.length;
    }
    const baseAlerts = status?.attention?.totalAlerts ?? 0;
    const activeServiceAlerts = degradedServices.filter((s) => !dismissed.has(s.id)).length;
    return pendingApprovalsCount + baseAlerts + activeServiceAlerts;
  }, [alerts, degradedServices, dismissed, items.length, pending, pendingApprovalsCount, status?.attention?.totalAlerts]);

  const dismissOne = (id: string) => {
    setDismissed((prev) => {
      const next = new Set(prev);
      next.add(id);
      saveDismissedIds(currentSessionBinding(), next);
      return next;
    });
  };

  const markAllRead = () => {
    const dismissibles = items.filter((item) => item.dismissible).map((item) => item.id);
    if (!dismissibles.length) return;
    setDismissed((prev) => {
      const next = new Set(prev);
      for (const id of dismissibles) next.add(id);
      saveDismissedIds(currentSessionBinding(), next);
      return next;
    });
  };

  return (
    <div ref={wrapRef} className="ws-notif-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="ws-notif-btn"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Bell className="h-4 w-4" aria-hidden="true" />
        <span className="sr-only">Notifications</span>
        {badgeCount > 0 && (
          <span className="ws-notif-badge">
            {badgeCount > 99 ? '99+' : badgeCount}
            <span className="sr-only"> active</span>
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notification centre"
          className="ws-notif-popover"
        >
          <div className="ws-notif-head">
            <div>
              <strong>Notifications</strong>
              <p className="ws-small ws-muted">Approvals, automation alerts and service status</p>
            </div>
            <div className="ws-row !gap-1.5">
              <button
                type="button"
                className="ws-btn ws-btn-sm"
                aria-label="Refresh notifications"
                disabled={loading}
                onClick={() => { refreshRuntime(true); void loadNotifications(); }}
              >
                <RefreshCcw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              </button>
              {items.some((item) => item.dismissible) && (
                <button
                  type="button"
                  className="ws-btn ws-btn-sm"
                  onClick={markAllRead}
                  title="Dismiss informational alerts"
                >
                  <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Mark read</span>
                </button>
              )}
              <button
                type="button"
                className="ws-btn ws-btn-sm"
                aria-label="Close notifications"
                onClick={() => { setOpen(false); triggerRef.current?.focus(); }}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="ws-notif-list">
            {error && (
              <div role="alert" className="ws-notice m-3" data-tone="deny">
                <span>{error}</span>
                <button type="button" className="ws-btn ws-btn-sm" onClick={() => void loadNotifications()}>Retry</button>
              </div>
            )}
            {loading && !alerts && !pending && !error && (
              <p aria-live="polite" className="ws-pad ws-small ws-muted">Checking notifications…</p>
            )}
            {!loading && !error && items.length === 0 && (
              <div className="ws-empty !py-8">
                <ShieldCheck className="mx-auto mb-2 h-6 w-6 text-[var(--ab-accent)]" aria-hidden="true" />
                <h3>All caught up</h3>
                <p>No pending approvals, interrupted automations or service alerts.</p>
              </div>
            )}
            {items.map((item) => {
              const Icon = item.kind === 'approval' ? ShieldCheck : item.kind === 'schedule' || item.kind === 'token' ? Clock : AlertTriangle;
              return (
                <div key={item.id} className="ws-notif-item">
                  <Link href={item.href} className="ws-notif-link" onClick={() => setOpen(false)}>
                    <span className="ws-notif-icon" data-tone={item.tone} aria-hidden="true">
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="ws-grow">
                      <span className="ws-between !gap-2">
                        <strong className="ws-small ws-break">{item.title}</strong>
                        <Tag tone={item.tone}>{item.badge}</Tag>
                      </span>
                      <span className="block ws-small ws-muted ws-break mt-0.5">{item.detail}</span>
                    </span>
                  </Link>
                  {item.dismissible && (
                    <button
                      type="button"
                      className="ws-notif-dismiss"
                      aria-label={`Dismiss notification: ${item.title}`}
                      onClick={() => dismissOne(item.id)}
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="ws-notif-foot">
            <Link href="/approvals" className="ws-link ws-small" onClick={() => setOpen(false)}>Approvals inbox</Link>
            <Link href="/settings" className="ws-link ws-small" onClick={() => setOpen(false)}>Alert channels</Link>
          </div>
        </div>
      )}
    </div>
  );
}
