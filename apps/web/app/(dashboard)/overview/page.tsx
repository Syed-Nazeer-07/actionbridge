'use client';

import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Blocks,
  Check,
  CheckCircle2,
  Copy,
  RefreshCcw,
  Server,
  Workflow,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MetricTile } from '@/components/MetricTile';
import { ProviderBadge } from '@/components/ProviderIcon';
import { useWorkspaceRuntime, useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { useToast } from '@/components/ToastProvider';
import { apiFetch, recentExecutionsPath } from '@/lib/api';

interface IntegrationItem {
  provider: string;
  displayName: string;
  connection: {
    status: string;
    externalAccountName: string | null;
    lastErrorMessage: string | null;
  };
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
  usage?: {attempts:number; successes:number; activeDays:number};
  backlog?: {queued:number; review:number; oldest:string|null};
  firstReadSeconds?: number | null;
  repeatedWorkflows7d?: number;
  firstRead?: string | null;
  integrations: IntegrationItem[];
  activeTokens: number;
  workflows: { active: number; total: number };
}

export default function OverviewPage() {
  const { toast } = useToast();
  const { status, health: platformStatus, refresh: refreshStatus } = useWorkspaceRuntime();
  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<OverviewSnapshot>('overview');
  const [recent, saveRecent] = useWorkspaceSnapshot<ActivityLog[]>('recent-executions');
  const [overview, setOverview] = useState(snapshot);
  const [logs, setLogs] = useState(recent);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);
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
        if (!controller.signal.aborted) setOverviewError(err instanceof Error ? err.message : 'Unable to load workspace metrics.');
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

  const integrations = overview?.integrations ?? [];
  const pendingApprovals = status?.pendingApprovals;
  const endpoint = status?.endpoint;
  const activeTokens = overview?.activeTokens;
  const connectedCount = integrations.filter((item) => item.connection.status === 'connected').length;
  const totalToolsReady = integrations.reduce((sum, item) => sum + item.toolsAvailableCount, 0);
  const failedCount = logs?.filter((log) => log.status === 'failed' || log.status === 'denied').length;
  const attentionCount = pendingApprovals !== undefined && failedCount !== undefined
    ? pendingApprovals + failedCount : undefined;
  const progressPct = integrations.length ? Math.round((connectedCount / integrations.length) * 100) : 0;

  const copyUrl = async () => {
    if (!endpoint) return;
    try {
      await navigator.clipboard.writeText(endpoint.url);
      setCopied(true);
      toast.success('Copied MCP endpoint URL.');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('Could not access clipboard. You can select the URL directly.');
    }
  };

  const setupSteps = [
    { title: 'Connect an app', detail: 'Link a provider account.', href: '/integrations', done: connectedCount > 0, icon: Blocks },
    { title: 'Create an access token', detail: 'Give an MCP client scoped access.', href: '/mcp', done: (activeTokens ?? 0) > 0, icon: Server },
    { title: 'Try a tool', detail: 'Inspect and run a provider tool.', href: '/explorer', done: logs?.some(log => log.status === 'success') === true, icon: Activity },
  ];
  const setupCount = setupSteps.filter(step => step.done).length;
  const showSetup = overview && logs && setupCount < setupSteps.length;
  const nextStep = setupSteps.find(step => !step.done);

  return <div className="ws-overview">
    <div className="ws-overview-heading">
      <div><h1>Overview</h1><p>Manage your connections and automation.</p></div>
      <div className="ws-heading-actions"><button type="button" onClick={() => { refreshStatus(); void loadOverview(); }} disabled={refreshing} aria-label="Refresh overview" className="ab-secondary-button"><RefreshCcw size={15} className={refreshing?'animate-spin':''}/> Refresh</button><Link href="/workflows" className="ab-primary-button"><Workflow size={16}/> Workflows <ArrowRight size={15}/></Link></div>
    </div>
    {overviewError && <div role="alert" className="ws-notice"><span>{overviewError}</span><button onClick={() => void loadOverview()} type="button">Retry</button></div>}
    {Boolean(pendingApprovals) && <div className="ws-notice"><ShieldAlert size={18}/><span><strong>{pendingApprovals}</strong> pending approval{pendingApprovals===1?'':'s'}</span><Link href="/approvals">Review requests <ArrowRight size={15}/></Link></div>}
    {showSetup && <section className="ws-setup" aria-label="Getting Started Checklist">
      <div className="ws-setup-intro"><div><span className="ws-section-kicker">Workspace setup</span><h2>Getting Started Checklist</h2><p>Connect your first tools in a few simple steps.</p></div><div className="ws-setup-progress"><span>{setupCount} of 3 ready</span><div role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={3} aria-valuenow={setupCount}><i style={{width:(setupCount/3*100)+'%'}}/></div></div></div>
      <div className="ws-setup-steps">{setupSteps.map((step,i)=><Link key={step.href} href={step.href} className="ws-setup-step" data-done={step.done} data-next={step===nextStep}><span className="ws-setup-index">{step.done?<Check size={17}/>:<step.icon size={18} strokeWidth={1.7}/>}</span><div><small>Step {i+1}{step.done?' · Ready':''}</small><strong>{step.title}</strong><p>{step.detail}</p></div><ArrowRight size={16} className="ws-step-arrow"/></Link>)}</div>
      <p className="ws-setup-note">For a first client test, connect GitHub, allow only github_list_repositories on a read-only token and copy the MCP configuration into your client. Ask it to list repositories, then confirm the read in <Link href="/activity" className="underline">Activity</Link>.</p>
    </section>}
    {overview?.usage && overview.backlog && <section className="ab-panel flex flex-wrap items-center justify-between gap-4 p-4 text-sm" aria-label="Automation and usage">
      <div><strong>Automation · {overview.automation === 'local' ? 'Manual runs only' : overview.automation}</strong>
        <p>{overview.backlog.queued} queued · <Link className="underline" href="/workflows">{overview.backlog.review} need review</Link></p>
        {overview.backlog.oldest && <p>Oldest queued run {new Date(overview.backlog.oldest).toLocaleString()}</p>}</div>
      <div><strong>Month to date · UTC</strong><p>{overview.usage.successes} successful of {overview.usage.attempts} logged attempts · {overview.usage.activeDays} active days</p>
        {overview.repeatedWorkflows7d != null && <p>Workflows successful on multiple UTC days in the last 7 days · {overview.repeatedWorkflows7d}</p>}</div>
      <div><strong>First MCP read</strong><p>{overview.firstRead ? new Date(overview.firstRead).toLocaleString() : <Link className="underline" href="/mcp">Inspect a read-only agent, then call a tool from your client</Link>}</p>
        {overview.firstReadSeconds != null && <p>{Math.ceil(overview.firstReadSeconds / 60)} min after signup</p>}</div>
    </section>}
    <section aria-label="Workspace metrics"  className="ws-stats">
      <MetricTile label="Connected providers" value={overview ? `${connectedCount} / ${integrations.length}` : '—'} detail={overview ? `${totalToolsReady} authorized tools` : 'Authorized tools'} icon={Blocks}><div className="ws-mini-progress" aria-hidden="true"><i style={{width:progressPct+'%'}}/></div></MetricTile>
      <MetricTile label="MCP gateway" value={endpoint?.enabled ? 'Enabled' : endpoint ? 'Disabled' : status ? 'Not configured' : '—'} detail={activeTokens === undefined ? `API ${platformStatus}` : `${activeTokens} active token${activeTokens === 1 ? '' : 's'} · API ${platformStatus}`} icon={Server} tone={platformStatus === 'ok' && endpoint?.enabled ? 'positive' : 'caution'}/>
      <MetricTile label="Active workflows" value={overview ? `${overview.workflows.active} / ${overview.workflows.total}` : '—'} detail="Enabled and not paused" icon={Workflow}/>
      <MetricTile label="Attention needed" value={attentionCount ?? '—'} detail={attentionCount === undefined ? 'Approvals and recent failures' : `${pendingApprovals} approvals · ${failedCount} recent failures/denials`} icon={ShieldAlert} tone={attentionCount === undefined ? undefined : attentionCount > 0 ? 'caution' : 'positive'}/>
    </section>
    <section className="ws-quick-actions" aria-label="Quick actions">
      <div className="ws-quick-intro"><h2>Quick actions</h2><p>Jump straight into your next task.</p></div>
      <Link href="/workflows" className="ws-quick-action"><Workflow size={20} strokeWidth={1.7}/><span><strong>Build a workflow</strong><small>Automate a sequence of steps</small></span><ArrowRight size={15}/></Link>
      <Link href="/explorer" className="ws-quick-action"><Activity size={20} strokeWidth={1.7}/><span><strong>Explore tools</strong><small>Inspect available operations</small></span><ArrowRight size={15}/></Link>
      <Link href="/mcp" className="ws-quick-action"><Server size={20} strokeWidth={1.7}/><span><strong>Manage AI access</strong><small>Configure scoped MCP access</small></span><ArrowRight size={15}/></Link>
    </section>
    <div className="ws-overview-grid">
      <section className="ws-section" aria-label="Provider connections"><div className="ws-section-head"><div><h2>Connections</h2><p>{overview ? `${connectedCount} of ${integrations.length} apps connected` : 'Provider connections'}</p></div><Link href="/integrations">Manage <ArrowRight size={14}/></Link></div>
      <div className="ws-connection-list">{integrations.map(item=>{const connected=item.connection.status==='connected';return <Link href="/integrations" key={item.provider} className="ws-connection-row"><ProviderBadge provider={item.provider} size="sm"/><div className="ws-row-name"><strong>{item.displayName}</strong><small>{connected?item.connection.externalAccountName||'Connected':item.connection.lastErrorMessage||'Not connected'}</small></div><span className="ws-connection-state" data-connected={connected}><i/>{connected?'Connected':item.connection.status}</span><ArrowRight size={14} className="ws-row-arrow"/></Link>})}</div></section>
      <section className="ws-section" aria-label="Recent executions"><div className="ws-section-head"><div><h2>Recent executions</h2><p>Latest activity across your tools</p></div><Link href="/activity">View log <ArrowRight size={14}/></Link></div>
      {activityError && <p role="alert" className="text-sm px-4 py-2">{activityError} <button type="button" className="underline" onClick={() => void loadOverview()}>Retry</button></p>}
      {logs && (logs.length===0?<div className="ws-empty"><div className="ws-empty-visual" aria-hidden="true"><Activity size={27} strokeWidth={1.4}/><span/><span/></div><h3>No executions yet</h3><p>Run a tool or workflow to see the results here.</p><Link href="/explorer" className="ab-secondary-button">Explore tools <ArrowRight size={14}/></Link></div>:<div className="ws-execution-list">{logs.slice(0,7).map(log=><Link href="/activity" key={log.id} className="ws-execution-row"><div className="ws-execution-icon">{log.status==='success'?<CheckCircle2 size={18} className="text-emerald-600 dark:text-emerald-400"/>:log.status==='approval_required'?<AlertTriangle size={18} className="text-amber-600 dark:text-amber-400"/>:<XCircle size={18} className="text-rose-600 dark:text-rose-400"/>}</div><div className="ws-row-name"><strong>{log.toolName}</strong><small>{log.source} · {log.durationMs}ms{log.safeErrorMessage?' · '+log.safeErrorMessage:''}</small></div><time dateTime={log.createdAt}>{new Date(log.createdAt).toLocaleTimeString()}</time></Link>)}</div>)}
      </section>
    </div>
    {endpoint && <section className="ws-endpoint"><div className="ws-endpoint-icon"><Server size={20} strokeWidth={1.7}/></div><div className="ws-endpoint-copy"><h2>MCP endpoint</h2><code>{endpoint.url}</code></div><button type="button" className="ab-secondary-button" onClick={copyUrl} aria-label={copied ? "Copied endpoint URL" : "Copy URL for MCP endpoint"}>{copied?<Check size={15}/>:<Copy size={15}/>} {copied?'Copied':'Copy URL'}</button><Link href="/mcp" className="ws-endpoint-link">Configure <ArrowRight size={15}/></Link></section>}
    {lastUpdated&&<p className="ws-snapshot">Last updated at {lastUpdated.toLocaleTimeString()}</p>}
  </div>;
}
