'use client';

import { Activity, ArrowRight, Blocks, Check, Copy, KeyRound, Plug, RefreshCcw, ShieldCheck, Workflow } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppIcon, EmptyState, PageHeader, ServiceStatusItem, StatCard, Tag, actionLabel, ago, type Tone } from '@/components/app/ui';
import { useVerifiedWorkspaceUser, useWorkspaceRuntime, useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { useToast } from '@/components/ToastProvider';
import { apiFetch, recentExecutionsPath } from '@/lib/api';
import { providerName } from '@/lib/provider-directory';

interface IntegrationItem {
  provider: string;
  displayName: string;
  connection: { status: string; externalAccountName: string | null; lastErrorMessage: string | null };
  toolsAvailableCount: number;
}

interface ActivityLog {
  id: string;
  provider: string;
  toolName: string;
  source: string;
  status: string;
  durationMs: number;
  safeErrorMessage: string | null;
  createdAt: string;
}

interface OverviewSnapshot {
  automation?: string;
  worker?: {
    status: string;
    ok: boolean;
    lastHeartbeatAt?: string | null;
    heartbeatAgeMs?: number | null;
    restarts?: number;
  };
  overdueSchedules?: number;
  usage?: { attempts: number; successes: number; activeDays: number; avgDurationMs?: number | null };
  backlog?: { queued: number; review: number; oldest: string | null };
  firstReadSeconds?: number | null;
  repeatedWorkflows7d?: number;
  firstRead?: string | null;
  integrations: IntegrationItem[];
  activeTokens: number;
  connectedClients?: number;
  expiringTokensCount?: number;
  workflows: { active: number; total: number };
  // Absent from an API that has not been redeployed yet.
  clients?: Array<{ id?: string; name: string; lastUsedAt: string | null; expiresAt?: string | null; connected?: boolean; expiringSoon?: boolean }>;
  automations?: Array<{ name: string; triggerType: string; enabled: boolean; paused: boolean; lastRun: { status: string; createdAt: string } | null }>;
}

interface Waiting {
  id: string;
  title: string;
  app: string | null;
  detail: string;
}

const STATUS: Record<string, [Tone | undefined, string]> = {
  success: ['ok', 'Succeeded'], succeeded: ['ok', 'Succeeded'],
  failed: ['deny', 'Failed'], denied: ['deny', 'Denied'], rate_limited: ['deny', 'Rate limited'],
  approval_required: ['wait', 'Needs approval'], awaiting_approval: ['wait', 'Needs approval'], needs_review: ['wait', 'Needs review'],
};
const statusTag = (status: string) => {
  const [tone, label] = STATUS[status] ?? [undefined, status.replaceAll('_', ' ')];
  return <Tag tone={tone}>{label}</Tag>;
};

const TRIGGERS: Record<string, string> = {
  manual: 'When you press Run',
  schedule: 'On a schedule',
  webhook_github: 'When GitHub sends an event',
  webhook_slack: 'When Slack sends an event',
  webhook_incoming: 'When another app calls its web address',
};

const SOURCE_LABELS: Record<string, string> = {
  mcp: 'AI client',
  explorer: 'Try a tool',
  workflow: 'Automation',
};

export default function OverviewPage() {
  const { toast } = useToast();
  const user = useVerifiedWorkspaceUser();
  const { status, health: platformStatus, services, refresh: refreshStatus } = useWorkspaceRuntime();
  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<OverviewSnapshot>('overview');
  const [recent, saveRecent] = useWorkspaceSnapshot<ActivityLog[]>('recent-executions');
  const [overview, setOverview] = useState(snapshot);
  const [logs, setLogs] = useState(recent);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const request = useRef<AbortController | null>(null);

  const loadOverview = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRefreshing(true);
    setOverviewError(null);
    setActivityError(null);

    const summary = apiFetch<OverviewSnapshot>('/api/workspace/overview', { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setOverview(data);
        saveSnapshot(data);
        setLastUpdated(new Date());
      })
      .catch((err) => {
        if (!controller.signal.aborted) setOverviewError(err instanceof Error ? err.message : 'Unable to load your workspace.');
      });
    const activity = apiFetch<{ logs: ActivityLog[] }>(recentExecutionsPath, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setLogs(data.logs);
        saveRecent(data.logs);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setActivityError(err instanceof Error ? err.message : 'Unable to load recent activity.');
      });

    await Promise.all([summary, activity]);
    if (request.current === controller) {
      request.current = null;
      setRefreshing(false);
    }
  }, [saveRecent, saveSnapshot]);

  useEffect(() => {
    void loadOverview();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [loadOverview]);

  // Keep the recent execution feed fresh in the background without jarring reloads.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || request.current) return;
      void apiFetch<{ logs: ActivityLog[] }>(recentExecutionsPath)
        .then((data) => {
          setLogs(data.logs);
          saveRecent(data.logs);
        })
        .catch(() => undefined);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [saveRecent]);

  const pendingApprovals = status?.pendingApprovals ?? 0;
  useEffect(() => {
    if (!pendingApprovals) { setWaiting([]); return; }
    const controller = new AbortController();
    apiFetch<{
      approvals: Array<{ id: string; provider: string; toolName: string; summary: string }>;
      workflowApprovals?: Array<{ id: string; workflowName: string; summary: string }>;
    }>('/api/approvals?status=pending', { signal: controller.signal })
      .then((data) => setWaiting([
        ...data.approvals.map((a) => ({ id: a.id, title: actionLabel(a.toolName), app: providerName(a.provider), detail: a.summary })),
        ...(data.workflowApprovals ?? []).map((a) => ({ id: a.id, title: a.workflowName, app: null, detail: a.summary })),
      ]))
      .catch(() => undefined); // The count and the link to Approvals still show.
    return () => controller.abort();
  }, [pendingApprovals]);

  const integrations = overview?.integrations ?? [];
  const connected = integrations.filter((item) => item.connection.status === 'connected');
  const activeTokens = overview?.activeTokens ?? 0;
  const connectedClients = overview?.connectedClients ?? (overview?.clients?.filter((c) => Boolean(c.lastUsedAt)).length ?? 0);
  const expiringTokensCount = overview?.expiringTokensCount ?? status?.attention?.expiringTokens ?? 0;
  const endpoint = status?.endpoint;
  const firstName = user?.name.split(/\s+/)[0];

  const steps = [
    { title: 'Connect an app', href: '/integrations', done: connected.length > 0 },
    { title: 'Connect your AI client', href: '/mcp', done: connectedClients > 0 },
    { title: 'Make the first call', href: '/explorer', done: Boolean(overview?.firstRead) || logs?.some((log) => log.status === 'success') === true },
  ];
  const doneCount = steps.filter((step) => step.done).length;
  const nextStep = steps.findIndex((step) => !step.done);
  // Only the last step depends on recent activity, so earlier steps do not wait for it.
  const showSetup = Boolean(overview && nextStep !== -1 && (nextStep < 2 || logs));
  const showBridge = Boolean(overview && (connected.length || activeTokens || pendingApprovals));

  const reviewCount = overview?.backlog?.review ?? status?.attention?.interruptedRuns ?? 0;
  const overdueCount = overview?.overdueSchedules ?? status?.attention?.overdueSchedules ?? 0;
  const failedRuns7d = status?.attention?.failedRuns7d ?? 0;
  const attentionTotal = pendingApprovals + reviewCount + overdueCount + failedRuns7d + expiringTokensCount;
  const showAttentionPanel = Boolean(overview && (pendingApprovals > 0 || reviewCount > 0 || overdueCount > 0 || expiringTokensCount > 0));

  const attempts = overview?.usage?.attempts ?? 0;
  const successes = overview?.usage?.successes ?? 0;
  const successRate = attempts > 0 ? Math.round((successes / attempts) * 100) : null;
  const avgDurationMs = overview?.usage?.avgDurationMs ?? null;
  const totalReadyTools = connected.reduce((sum, item) => sum + item.toolsAvailableCount, 0);

  const workerStatus = services?.worker?.status ?? overview?.worker?.status ?? overview?.automation;
  const workerOk = services?.worker?.ok ?? (workerStatus === 'healthy' || workerStatus === 'local');
  const serviceList = [
    {
      name: 'API',
      ok: services?.api ? services.api.ok : platformStatus === 'ok',
      statusLabel: services?.api ? (services.api.ok ? 'Operational' : 'Degraded') : (platformStatus === 'ok' ? 'Operational' : platformStatus === 'degraded' ? 'Degraded' : 'Checking'),
      tone: (services?.api ? (services.api.ok ? 'ok' : 'deny') : (platformStatus === 'ok' ? 'ok' : platformStatus === 'degraded' ? 'wait' : undefined)) as Tone | undefined,
      detail: services?.api ? `Gateway uptime ${services.api.uptimeSeconds}s` : 'REST and MCP HTTP gateway',
    },
    {
      name: 'Database',
      ok: services?.database?.ok ?? (platformStatus === 'ok'),
      statusLabel: services?.database ? (services.database.ok ? 'Connected' : 'Unavailable') : (platformStatus === 'ok' ? 'Connected' : 'Checking'),
      tone: (services?.database ? (services.database.ok ? 'ok' : 'deny') : (platformStatus === 'ok' ? 'ok' : undefined)) as Tone | undefined,
      detail: services?.database ? `${services.database.dialect}${services.database.latencyMs != null ? ` · ${services.database.latencyMs} ms` : ''}` : 'PostgreSQL storage',
    },
    {
      name: 'Queue',
      ok: services?.queue?.ok ?? (platformStatus === 'ok'),
      statusLabel: services?.queue ? (services.queue.ok ? 'Connected' : 'Unavailable') : (platformStatus === 'ok' ? 'Connected' : 'Checking'),
      tone: (services?.queue ? (services.queue.ok ? 'ok' : 'deny') : (platformStatus === 'ok' ? 'ok' : undefined)) as Tone | undefined,
      detail: services?.queue ? `${services.queue.driver}${services.queue.latencyMs != null ? ` · ${services.queue.latencyMs} ms` : ''}` : 'Workflow job queue',
    },
    {
      name: 'Automation worker',
      ok: workerOk,
      statusLabel: workerStatus === 'healthy' ? 'Healthy' : workerStatus === 'local' ? 'Local mode' : workerStatus === 'delayed' ? 'Delayed' : workerStatus === 'offline' ? 'Offline' : 'Checking',
      tone: (workerStatus === 'healthy' || workerStatus === 'local' ? 'ok' : workerStatus === 'delayed' ? 'wait' : workerStatus === 'offline' ? 'deny' : undefined) as Tone | undefined,
      detail: workerStatus === 'local'
        ? 'In-process memory runner'
        : (overview?.worker?.heartbeatAgeMs ?? services?.worker?.heartbeatAgeMs) != null
          ? `Heartbeat ${Math.round(((overview?.worker?.heartbeatAgeMs ?? services?.worker?.heartbeatAgeMs) ?? 0) / 1000)}s ago`
          : 'Background scheduler and dispatcher',
    },
  ];
  const healthyServicesCount = serviceList.filter((s) => s.ok).length;

  const copyUrl = async () => {
    if (!endpoint) return;
    try {
      await navigator.clipboard.writeText(endpoint.url);
      toast.success('Copied MCP endpoint URL.');
    } catch {
      toast.error('Could not access the clipboard. Copy the address from AI clients instead.');
    }
  };

  return (
    <div className="ws-page">
      <PageHeader title="Home" intro={pendingApprovals ? `${pendingApprovals} request${pendingApprovals === 1 ? ' is' : 's are'} waiting for you.` : 'Nothing is waiting for you.'}>
        <button type="button" className="ws-btn" aria-label="Refresh overview" disabled={refreshing} onClick={() => { refreshStatus(true); void loadOverview(); }}>
          <RefreshCcw size={15} className={refreshing ? 'animate-spin' : ''} aria-hidden="true" />Refresh
        </button>
      </PageHeader>

      <section className="ws-quick-actions" aria-label="Quick actions">
        <Link href="/integrations" className="ws-btn ws-btn-sm">
          <Blocks size={14} aria-hidden="true" />Connect app
        </Link>
        <Link href="/workflows" className="ws-btn ws-btn-sm">
          <Workflow size={14} aria-hidden="true" />Create automation
        </Link>
        <Link href="/mcp" className="ws-btn ws-btn-sm">
          <KeyRound size={14} aria-hidden="true" />Generate client token
        </Link>
        {endpoint && (
          <button type="button" className="ws-btn ws-btn-sm" onClick={copyUrl}>
            <Copy size={14} aria-hidden="true" />Copy endpoint
          </button>
        )}
      </section>

      {overviewError && <div role="alert" className="ws-notice" data-tone="deny"><span>{overviewError}</span><button type="button" className="ws-btn ws-btn-sm" onClick={() => void loadOverview()}>Retry</button></div>}
      {!overview && !overviewError && (
        <div className="sr-only" role="status" aria-live="polite" aria-busy="true">
          Retrieving workspace summary
        </div>
      )}

      {overview && (
        <section className="ws-kpi-grid" aria-label="Workspace overview statistics">
          <StatCard
            label="Connected apps"
            value={`${connected.length} / ${integrations.length}`}
            hint={
              connected.length > 0
                ? `${totalReadyTools} action${totalReadyTools === 1 ? '' : 's'} ready · ${connectedClients > 0 ? `${connectedClients} client${connectedClients === 1 ? '' : 's'} connected` : activeTokens > 0 ? `${activeTokens} token${activeTokens === 1 ? '' : 's'} awaiting client` : '0 clients'}`
                : 'Connect your first app'
            }
            tone={connected.length > 0 ? 'ok' : undefined}
          />
          <StatCard
            label="Needs attention"
            value={attentionTotal}
            hint={attentionTotal > 0 ? `${pendingApprovals} waiting · ${reviewCount + overdueCount + failedRuns7d + expiringTokensCount} alert${reviewCount + overdueCount + failedRuns7d + expiringTokensCount === 1 ? '' : 's'}` : 'No pending reviews or alerts'}
            tone={attentionTotal > 0 ? 'wait' : 'ok'}
          />
          <StatCard
            label="AI activity (month)"
            value={attempts}
            hint={attempts > 0 ? `${successRate}% succeeded${avgDurationMs != null ? ` · ${avgDurationMs} ms avg` : ''}` : 'No calls recorded yet'}
          />
          <StatCard
            label="System health"
            value={`${healthyServicesCount} / 4`}
            hint={platformStatus === 'ok' ? 'All services operational' : platformStatus === 'degraded' ? 'Service attention needed' : 'Checking platform status'}
            tone={platformStatus === 'ok' ? 'ok' : platformStatus === 'degraded' ? 'wait' : undefined}
          />
        </section>
      )}

      {showAttentionPanel && (
        <section className="ws-card ws-pad ws-stack" aria-label="Pending approvals and alerts">
          <div className="ws-between">
            <div>
              <h2>Requires your attention</h2>
              <p className="ws-small ws-muted">Pending write requests wait for your decision; interrupted or overdue runs need inspection.</p>
            </div>
            {pendingApprovals > 0 && (
              <Link href="/approvals" className="ws-btn ws-btn-pri ws-btn-sm">
                <ShieldCheck size={14} aria-hidden="true" />Review {pendingApprovals} request{pendingApprovals === 1 ? '' : 's'}
              </Link>
            )}
          </div>
          {waiting.length > 0 && (
            <div className="ws-list rounded-[10px] border border-[var(--ab-border)]">
              {waiting.slice(0, 4).map((item) => (
                <div key={item.id}>
                  <div className="ws-grow">
                    <div className="ws-row !gap-2">
                      <strong>{item.title}</strong>
                      {item.app && <Tag>{item.app}</Tag>}
                      <Tag tone="wait">Waiting</Tag>
                    </div>
                    <p className="ws-small ws-muted ws-break mt-0.5">{item.detail}</p>
                  </div>
                  <Link href={`/approvals?request=${encodeURIComponent(item.id)}`} className="ws-btn ws-btn-sm">Review</Link>
                </div>
              ))}
            </div>
          )}
          {reviewCount > 0 && (
            <div className="ws-notice" data-tone="wait">
              <span>{reviewCount} interrupted workflow run{reviewCount === 1 ? '' : 's'} require reconciliation.</span>
              <Link href="/workflows" className="ws-btn ws-btn-sm">Inspect runs</Link>
            </div>
          )}
          {overdueCount > 0 && (
            <div className="ws-notice" data-tone="wait">
              <span>{overdueCount} scheduled automation{overdueCount === 1 ? ' is' : 's are'} overdue.</span>
              <Link href="/workflows" className="ws-btn ws-btn-sm">Inspect schedules</Link>
            </div>
          )}
          {expiringTokensCount > 0 && (
            <div className="ws-notice" data-tone="wait">
              <span>{expiringTokensCount} AI client token{expiringTokensCount === 1 ? ' expires' : 's expire'} within 72 hours.</span>
              <Link href="/mcp" className="ws-btn ws-btn-sm">Rotate tokens</Link>
            </div>
          )}
        </section>
      )}

      {showSetup && (
        <section className="ws-card ws-pad ws-stack" aria-label="Getting Started Checklist">
          <div className="ws-between">
            <ol className="ws-steps">
              {steps.map((step, i) => (
                <li key={step.title} data-state={step.done ? 'done' : i === nextStep ? 'now' : 'later'}>
                  <i>{step.done ? <Check size={12} aria-label="Done" /> : i + 1}</i>
                  <Link href={step.href}>{step.title}</Link>
                </li>
              ))}
            </ol>
            <div role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={doneCount} className="ws-small ws-muted">{doneCount} of {steps.length} done</div>
          </div>
          {nextStep === 0 && (
            <div className="ws-stack">
              <div><h2>{firstName ? `Welcome, ${firstName}. ` : ''}Start by connecting one app</h2><p className="ws-muted">GitHub is the quickest: paste a token and you are done. {connected.length} of {integrations.length} apps connected.</p></div>
              <div className="ws-row">
                {['github', 'slack', 'notion'].map((id) => <Link key={id} href={`/integrations?app=${id}`} className="ws-btn"><AppIcon provider={id} size={22} />Connect {providerName(id)}</Link>)}
                <Link href="/integrations" className="ws-btn">See all {integrations.length}</Link>
              </div>
            </div>
          )}
          {nextStep === 1 && (
            <div className="ws-between">
              <div>
                <h2>{activeTokens > 0 ? 'Finish connecting your AI client' : 'Now connect your AI client'}</h2>
                <p className="ws-muted">
                  {activeTokens > 0
                    ? `${activeTokens} active token${activeTokens === 1 ? ' exists' : 's exist'}, waiting for your AI client's first authenticated call.`
                    : 'Create a token and paste the setup into Claude Code, Cursor, VS Code, Claude Desktop or Windsurf.'}
                </p>
              </div>
              <Link href="/mcp" className="ws-btn ws-btn-pri">Connect a client</Link>
            </div>
          )}
          {nextStep === 2 && <div className="ws-between"><div><h2>Make the first call</h2><p className="ws-muted">Ask your client to list your GitHub repositories, or try a read here. It shows up in Activity.</p></div><Link href="/explorer" className="ws-btn ws-btn-pri">Try a tool</Link></div>}
        </section>
      )}

      {showBridge && (
        <section className="ws-card ws-bridge" aria-label="Your bridge">
          <div>
            <h2>Your AI clients</h2>
            {overview?.clients?.map((client) => (
              <Link key={client.id ?? client.name} href="/mcp" className="ws-node">
                <span className="ws-avatar" aria-hidden="true">{client.name.charAt(0).toUpperCase()}</span>
                <span>
                  <strong>{client.name}</strong>
                  <small>
                    {client.lastUsedAt ? `Connected · Last call ${ago(client.lastUsedAt)}` : 'Token created · Awaiting first call'}
                    {client.expiringSoon ? ' · Expiring soon' : ''}
                  </small>
                </span>
              </Link>
            ))}
            {!overview?.clients?.length && <p className="ws-muted ws-small">{connectedClients ? `${connectedClients} connected client${connectedClients === 1 ? '' : 's'}` : activeTokens ? `${activeTokens} token${activeTokens === 1 ? '' : 's'} waiting for first call` : 'No client connected yet.'}</p>}
            <Link href="/mcp" className="ws-btn ws-btn-sm mt-1">Add a client</Link>
          </div>
          <div className="ws-wire" data-live={connectedClients > 0} aria-hidden="true" />
          <div className="ws-gate">
            <h2>{pendingApprovals ? 'Waiting for your approval' : 'Your rules are applied here'}</h2>
            {waiting.slice(0, 3).map((item) => (
              <div key={item.id} className="ws-request">
                <div className="ws-row"><strong>{item.title}</strong>{item.app && <Tag>{item.app}</Tag>}</div>
                <p className="ws-small ws-muted ws-break">{item.detail}</p>
              </div>
            ))}
            {pendingApprovals > 0
              ? <Link href="/approvals" className="ws-btn ws-btn-pri ws-btn-sm mt-3">Review {pendingApprovals} request{pendingApprovals === 1 ? '' : 's'}</Link>
              : <p className="ws-muted ws-small">Writes are blocked until you allow them, and can stop here to ask you first.</p>}
            {endpoint && (
              <div className="ws-row ws-small ws-muted mt-3">
                <span>{endpoint.enabled ? 'Endpoint on' : 'Endpoint off'}{platformStatus === 'ok' ? '' : `, API ${platformStatus}`}</span>
                <button type="button" className="ws-btn ws-btn-sm" onClick={copyUrl}><Copy size={13} aria-hidden="true" />Copy endpoint</button>
              </div>
            )}
          </div>
          <div className="ws-wire" data-live={connected.length > 0} aria-hidden="true" />
          <div>
            <h2>Connected apps</h2>
            {connected.slice(0, 4).map((item) => (
              <Link key={item.provider} href={`/integrations?app=${item.provider}`} className="ws-node">
                <AppIcon provider={item.provider} size={32} />
                <span><strong>{item.displayName}</strong><small>{item.toolsAvailableCount} action{item.toolsAvailableCount === 1 ? '' : 's'}</small></span>
              </Link>
            ))}
            <p className="ws-muted ws-small">{connected.length} of {integrations.length} apps connected</p>
            <Link href="/integrations" className="ws-btn ws-btn-sm mt-1">Add an app</Link>
          </div>
        </section>
      )}

      <div className="ws-two">
        <section className="ws-card" aria-label="Recent executions">
          <div className="ws-card-head">
            <div><h2>Recent activity</h2><p>Live execution feed across clients and automations</p></div>
            <Link href="/activity" className="ws-btn ws-btn-sm">View all</Link>
          </div>
          {activityError && <div role="alert" className="ws-notice mx-4 mb-4" data-tone="deny"><span>{activityError}</span><button type="button" className="ws-btn ws-btn-sm" onClick={() => void loadOverview()}>Retry</button></div>}
          {logs && (logs.length === 0
            ? <EmptyState icon={<Activity size={20} />} title="No activity yet" description="The first call from your AI client or a test run shows up here." action={<Link href="/explorer" className="ws-btn">Try a tool</Link>} />
            : <div className="ws-list">{logs.slice(0, 6).map((log) => (
                <div key={log.id}>
                  <AppIcon provider={log.provider} size={30} />
                  <div className="ws-grow">
                    <strong>{actionLabel(log.toolName)}</strong>
                    <p className="ws-small ws-muted">{SOURCE_LABELS[log.source] ?? log.source} · {log.durationMs} ms · {ago(log.createdAt)}</p>
                  </div>
                  {statusTag(log.status)}
                </div>
              ))}</div>)}
        </section>

        <section className="ws-card" aria-label="Connected apps">
          <div className="ws-card-head">
            <div><h2>Connected apps</h2><p>{overview ? `${connected.length} of ${integrations.length} connected` : 'Integration status'}</p></div>
            <Link href="/integrations" className="ws-btn ws-btn-sm">Manage all</Link>
          </div>
          {overview && (connected.length === 0
            ? <EmptyState
                icon={<Plug size={20} />}
                title="No apps connected yet"
                description="Connect GitHub, Slack, Gmail or Google Calendar once to share scoped access across your AI clients."
                action={<Link href="/integrations" className="ws-btn">Open directory</Link>}
              />
            : <div className="ws-list">{connected.slice(0, 6).map((item) => (
                <div key={item.provider}>
                  <AppIcon provider={item.provider} size={30} />
                  <div className="ws-grow">
                    <strong>{item.displayName}</strong>
                    <p className="ws-small ws-muted ws-break">
                      {item.connection.externalAccountName ?? 'Connected'} · {item.toolsAvailableCount} action{item.toolsAvailableCount === 1 ? '' : 's'}
                    </p>
                  </div>
                  <Tag tone={item.connection.lastErrorMessage ? 'wait' : 'ok'}>{item.connection.lastErrorMessage ? 'Warning' : 'Connected'}</Tag>
                  <Link href={`/integrations?app=${item.provider}`} className="ws-btn ws-btn-sm">Manage</Link>
                </div>
              ))}</div>)}
        </section>
      </div>

      <div className="ws-two">
        <section className="ws-card" aria-label="Automations">
          <div className="ws-card-head"><h2>Automations</h2><Link href="/workflows" className="ws-btn ws-btn-sm">Manage</Link></div>
          {overview && (overview.workflows.total === 0
            ? <EmptyState icon={<Workflow size={20} />} title="No automations yet" description="When something happens, do something: start from a ready-made template." action={<Link href="/workflows" className="ws-btn">Build an automation</Link>} />
            : overview.automations
              ? <div className="ws-list">{overview.automations.map((item) => (
                  <div key={item.name}>
                    <div className="ws-grow"><strong className="ws-break">{item.name}</strong><p className="ws-small ws-muted">{TRIGGERS[item.triggerType] ?? item.triggerType}{item.enabled && !item.paused ? '' : ', turned off'}</p></div>
                    {item.lastRun ? <>{statusTag(item.lastRun.status)}<span className="ws-small ws-muted">{ago(item.lastRun.createdAt)}</span></> : <Tag>Never run</Tag>}
                  </div>
                ))}</div>
              : <p className="ws-pad ws-muted">{overview.workflows.active} of {overview.workflows.total} turned on.</p>)}
          {Boolean(overview?.backlog?.review) && <div className="ws-notice mx-4 mb-4"><span>{overview!.backlog!.review} run{overview!.backlog!.review === 1 ? '' : 's'} need review</span><Link href="/workflows" className="ws-btn ws-btn-sm">Review <ArrowRight size={13} aria-hidden="true" /></Link></div>}
          {Boolean(overview?.overdueSchedules) && <div className="ws-notice mx-4 mb-4" data-tone="wait"><span>{overview!.overdueSchedules} scheduled automation{overview!.overdueSchedules === 1 ? ' is' : 's are'} overdue</span><Link href="/workflows" className="ws-btn ws-btn-sm">Inspect <ArrowRight size={13} aria-hidden="true" /></Link></div>}
        </section>

        <section className="ws-card" aria-label="System health">
          <div className="ws-card-head">
            <div><h2>System health</h2><p>Independent readiness for each core service</p></div>
            <Tag tone={platformStatus === 'ok' ? 'ok' : platformStatus === 'degraded' ? 'wait' : undefined}>
              {platformStatus === 'ok' ? 'All operational' : platformStatus === 'degraded' ? 'Degraded' : 'Checking'}
            </Tag>
          </div>
          <div className="ws-health-grid">
            {serviceList.map((svc) => (
              <ServiceStatusItem
                key={svc.name}
                name={svc.name}
                statusLabel={svc.statusLabel}
                detail={svc.detail}
                tone={svc.tone}
              />
            ))}
          </div>
        </section>
      </div>

      {overview?.usage && overview.backlog && (
        <details className="ws-card ws-pad ws-small">
          <summary className="font-semibold">Usage and automation details</summary>
          <dl className="ws-kv mt-3">
            <dt>API</dt><dd>{services?.api ? `Operational (${services.api.uptimeSeconds}s uptime)` : platformStatus === 'ok' ? 'Operational' : platformStatus}</dd>
            <dt>Database</dt><dd>{services?.database ? `${services.database.ok ? 'Connected' : 'Unavailable'} (${services.database.dialect}${services.database.latencyMs != null ? `, ${services.database.latencyMs} ms` : ''})` : 'Unknown'}</dd>
            <dt>Queue</dt><dd>{services?.queue ? `${services.queue.ok ? 'Connected' : 'Unavailable'} (${services.queue.driver}${services.queue.latencyMs != null ? `, ${services.queue.latencyMs} ms` : ''})` : 'Unknown'}</dd>
            <dt>Automation</dt><dd>{overview.automation === 'local' ? 'Manual runs only' : overview.automation}{overview.worker?.heartbeatAgeMs != null ? ` (worker heartbeat ${Math.round(overview.worker.heartbeatAgeMs / 1000)}s ago)` : ''}</dd>
            <dt>Queued runs</dt><dd>{overview.backlog.queued}{overview.backlog.oldest ? `, oldest ${new Date(overview.backlog.oldest).toLocaleString()}` : ''}</dd>
            <dt>This month (UTC)</dt><dd>{overview.usage.successes} successful of {overview.usage.attempts} logged attempts, {overview.usage.activeDays} active days</dd>
            {overview.repeatedWorkflows7d != null && <><dt>Repeat automations</dt><dd>{overview.repeatedWorkflows7d} succeeded on multiple UTC days in the last 7 days</dd></>}
            <dt>First MCP read</dt><dd>{overview.firstRead ? `${new Date(overview.firstRead).toLocaleString()}${overview.firstReadSeconds != null ? ` (${Math.ceil(overview.firstReadSeconds / 60)} min after signup)` : ''}` : 'Not yet'}</dd>
          </dl>
        </details>
      )}
      {lastUpdated && <p className="ws-small ws-muted">Last updated at {lastUpdated.toLocaleTimeString()}</p>}
    </div>
  );
}
