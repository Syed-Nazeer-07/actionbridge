'use client';

import { ArrowRight, Check, Copy, RefreshCcw } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppIcon, PageHeader, Tag, actionLabel, ago, type Tone } from '@/components/app/ui';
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
  usage?: { attempts: number; successes: number; activeDays: number };
  backlog?: { queued: number; review: number; oldest: string | null };
  firstReadSeconds?: number | null;
  repeatedWorkflows7d?: number;
  firstRead?: string | null;
  integrations: IntegrationItem[];
  activeTokens: number;
  workflows: { active: number; total: number };
  // Absent from an API that has not been redeployed yet.
  clients?: Array<{ name: string; lastUsedAt: string | null }>;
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

export default function OverviewPage() {
  const { toast } = useToast();
  const user = useVerifiedWorkspaceUser();
  const { status, health: platformStatus, refresh: refreshStatus } = useWorkspaceRuntime();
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
  const endpoint = status?.endpoint;
  const firstName = user?.name.split(/\s+/)[0];

  const steps = [
    { title: 'Connect an app', href: '/integrations', done: connected.length > 0 },
    { title: 'Connect your AI client', href: '/mcp', done: activeTokens > 0 },
    { title: 'Make the first call', href: '/explorer', done: Boolean(overview?.firstRead) || logs?.some((log) => log.status === 'success') === true },
  ];
  const doneCount = steps.filter((step) => step.done).length;
  const nextStep = steps.findIndex((step) => !step.done);
  // Only the last step depends on recent activity, so earlier steps do not wait for it.
  const showSetup = Boolean(overview && nextStep !== -1 && (nextStep < 2 || logs));
  const showBridge = Boolean(overview && (connected.length || activeTokens || pendingApprovals));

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
        <button type="button" className="ws-btn" aria-label="Refresh overview" disabled={refreshing} onClick={() => { refreshStatus(); void loadOverview(); }}>
          <RefreshCcw size={15} className={refreshing ? 'animate-spin' : ''} aria-hidden="true" />Refresh
        </button>
      </PageHeader>

      {overviewError && <div role="alert" className="ws-notice" data-tone="deny"><span>{overviewError}</span><button type="button" className="ws-btn ws-btn-sm" onClick={() => void loadOverview()}>Retry</button></div>}
      {!overview && !overviewError && <div className="ws-card ws-empty" role="status"><p>Loading your workspace…</p></div>}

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
          {nextStep === 1 && <div className="ws-between"><div><h2>Now connect your AI client</h2><p className="ws-muted">Create a token and paste the setup into Claude Code, Cursor or VS Code.</p></div><Link href="/mcp" className="ws-btn ws-btn-pri">Connect a client</Link></div>}
          {nextStep === 2 && <div className="ws-between"><div><h2>Make the first call</h2><p className="ws-muted">Ask your client to list your GitHub repositories, or try a read here. It shows up in Activity.</p></div><Link href="/explorer" className="ws-btn ws-btn-pri">Try a tool</Link></div>}
        </section>
      )}

      {showBridge && (
        <section className="ws-card ws-bridge" aria-label="Your bridge">
          <div>
            <h2>Your AI clients</h2>
            {overview?.clients?.map((client) => (
              <Link key={client.name} href="/mcp" className="ws-node">
                <span className="ws-avatar" aria-hidden="true">{client.name.charAt(0).toUpperCase()}</span>
                <span><strong>{client.name}</strong><small>{client.lastUsedAt ? `Last call ${ago(client.lastUsedAt)}` : 'No calls yet'}</small></span>
              </Link>
            ))}
            {!overview?.clients?.length && <p className="ws-muted ws-small">{activeTokens ? `${activeTokens} active token${activeTokens === 1 ? '' : 's'}` : 'No client connected yet.'}</p>}
            <Link href="/mcp" className="ws-btn ws-btn-sm mt-1">Add a client</Link>
          </div>
          <div className="ws-wire" data-live={activeTokens > 0} aria-hidden="true" />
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
          <div className="ws-card-head"><h2>Recent activity</h2><Link href="/activity" className="ws-btn ws-btn-sm">View all</Link></div>
          {activityError && <div role="alert" className="ws-notice mx-4 mb-4" data-tone="deny"><span>{activityError}</span><button type="button" className="ws-btn ws-btn-sm" onClick={() => void loadOverview()}>Retry</button></div>}
          {logs && (logs.length === 0
            ? <div className="ws-empty"><h3>No activity yet</h3><p>The first call from your AI client or a test run shows up here.</p><Link href="/explorer" className="ws-btn">Try a tool</Link></div>
            : <div className="ws-list">{logs.slice(0, 5).map((log) => (
                <div key={log.id}>
                  <AppIcon provider={log.provider} size={30} />
                  <div className="ws-grow"><strong>{actionLabel(log.toolName)}</strong><p className="ws-small ws-muted">{log.source}, {ago(log.createdAt)}</p></div>
                  {statusTag(log.status)}
                </div>
              ))}</div>)}
        </section>

        <section className="ws-card" aria-label="Automations">
          <div className="ws-card-head"><h2>Automations</h2><Link href="/workflows" className="ws-btn ws-btn-sm">Manage</Link></div>
          {overview && (overview.workflows.total === 0
            ? <div className="ws-empty"><h3>No automations yet</h3><p>When something happens, do something: start from a ready-made one.</p><Link href="/workflows" className="ws-btn">Build an automation</Link></div>
            : overview.automations
              ? <div className="ws-list">{overview.automations.map((item) => (
                  <div key={item.name}>
                    <div className="ws-grow"><strong className="ws-break">{item.name}</strong><p className="ws-small ws-muted">{TRIGGERS[item.triggerType] ?? item.triggerType}{item.enabled && !item.paused ? '' : ', turned off'}</p></div>
                    {item.lastRun ? <>{statusTag(item.lastRun.status)}<span className="ws-small ws-muted">{ago(item.lastRun.createdAt)}</span></> : <Tag>Never run</Tag>}
                  </div>
                ))}</div>
              : <p className="ws-pad ws-muted">{overview.workflows.active} of {overview.workflows.total} turned on.</p>)}
          {Boolean(overview?.backlog?.review) && <div className="ws-notice mx-4 mb-4"><span>{overview!.backlog!.review} run{overview!.backlog!.review === 1 ? '' : 's'} need review</span><Link href="/workflows" className="ws-btn ws-btn-sm">Review <ArrowRight size={13} aria-hidden="true" /></Link></div>}
        </section>
      </div>

      {overview?.usage && overview.backlog && (
        <details className="ws-card ws-pad ws-small">
          <summary className="font-semibold">Usage and automation details</summary>
          <dl className="ws-kv mt-3">
            <dt>Automation</dt><dd>{overview.automation === 'local' ? 'Manual runs only' : overview.automation}</dd>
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
