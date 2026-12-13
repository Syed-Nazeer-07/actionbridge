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
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { useToast } from '@/components/ToastProvider';
import { apiFetch } from '@/lib/api';

interface IntegrationItem {
  provider: string;
  displayName: string;
  connection: {
    status: string;
    externalAccountName: string | null;
    lastErrorMessage: string | null;
  };
  toolsAvailableCount: number;
  toolsTotalCount: number;
}

interface EndpointItem {
  id: string;
  name: string;
  enabled: boolean;
  url: string;
  slugUrl: string;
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

interface WorkflowSummary {
  id: string;
  enabled: boolean;
  paused: boolean;
}

interface TokenSummary {
  revokedAt: string | null;
  expiresAt: string | null;
}

async function readPlatformStatus(): Promise<'ok' | 'degraded' | 'unavailable'> {
  try {
    // Unlike apiFetch, preserve the useful JSON from a degraded /health (503).
    const response = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    const data = (await response.json()) as { status?: string };
    if (data.status === 'ok' || data.status === 'degraded') return data.status;
  } catch {
    // Health status is secondary to the authenticated workspace snapshot.
  }
  return 'unavailable';
}

export default function OverviewPage() {
  const { toast } = useToast();
  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<{
    integrations: IntegrationItem[];
    endpoint: EndpointItem | null;
    logs: ActivityLog[];
    pendingApprovals: number;
    activeTokens: number;
    workflows: WorkflowSummary[];
    platformStatus: 'ok' | 'degraded' | 'unavailable';
    lastUpdated: Date;
  }>('overview');
  const [integrations, setIntegrations] = useState(() => snapshot?.integrations ?? []);
  const [endpoint, setEndpoint] = useState(() => snapshot?.endpoint ?? null);
  const [logs, setLogs] = useState(() => snapshot?.logs ?? []);
  const [pendingApprovals, setPendingApprovals] = useState(() => snapshot?.pendingApprovals ?? 0);
  const [activeTokens, setActiveTokens] = useState(() => snapshot?.activeTokens ?? 0);
  const [workflows, setWorkflows] = useState(() => snapshot?.workflows ?? []);
  const [platformStatus, setPlatformStatus] = useState(() => snapshot?.platformStatus ?? 'unavailable');
  const [lastUpdated, setLastUpdated] = useState(() => snapshot?.lastUpdated ?? null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(() => !snapshot);
  const loadingRef = useRef(false);
  const healthVersion = useRef(0);

  const loadOverview = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setRefreshing(true);
    try {
      const version = ++healthVersion.current;
      const healthPromise = readPlatformStatus();
      const [intRes, epRes, actRes, appRes, tokRes, wfRes] = await Promise.all([
        apiFetch<{ integrations: IntegrationItem[] }>('/api/integrations'),
        apiFetch<{ endpoints: EndpointItem[] }>('/api/mcp/endpoints'),
        apiFetch<{ logs: ActivityLog[] }>('/api/activity?limit=12'),
        apiFetch<{ approvals: Array<{ id: string }> }>('/api/approvals?status=pending'),
        apiFetch<{ tokens: TokenSummary[] }>('/api/mcp/tokens'),
        apiFetch<{ workflows: WorkflowSummary[] }>('/api/workflows'),
      ]);
      setIntegrations(intRes.integrations);
      setEndpoint(epRes.endpoints[0] ?? null);
      setLogs(actRes.logs);
      setPendingApprovals(appRes.approvals.length);
      const now = Date.now();
      const tokens = tokRes.tokens.filter((token) => !token.revokedAt &&
        (!token.expiresAt || Date.parse(token.expiresAt) > now)).length;
      const updated = new Date(now);
      setActiveTokens(tokens);
      setWorkflows(wfRes.workflows);
      setLastUpdated(updated);
      const nextSnapshot = {
        integrations: intRes.integrations, endpoint: epRes.endpoints[0] ?? null,
        logs: actRes.logs, pendingApprovals: appRes.approvals.length, activeTokens: tokens,
        workflows: wfRes.workflows, platformStatus: 'unavailable' as const, lastUpdated: updated,
      };
      saveSnapshot(nextSnapshot);
      void healthPromise.then(healthStatus => {
        if (healthVersion.current === version) setPlatformStatus(healthStatus);
      });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace data.');
    } finally {
      setLoading(false);
      setRefreshing(false);
      loadingRef.current = false;
    }
  }, [saveSnapshot]);

  useEffect(() => {
    void loadOverview();
    return () => { healthVersion.current++; };
  }, [loadOverview]);

  const connectedCount = integrations.filter((i) => i.connection.status === 'connected').length;
  const totalToolsReady = integrations.reduce((acc, i) => acc + i.toolsAvailableCount, 0);
  const failedLogs = logs.filter((l) => l.status === 'failed' || l.status === 'denied');
  const activeWorkflows = workflows.filter((w) => w.enabled && !w.paused).length;
  const progressPct = integrations.length
    ? Math.round((connectedCount / integrations.length) * 100)
    : 0;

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

  if (loading) {
    return <div className="ws-overview" aria-busy="true">
      <div className="ws-overview-heading"><div><h1>Overview</h1><p>Manage your connections and automation.</p></div><div className="ws-heading-actions"><Link href="/workflows" className="ab-primary-button"><Workflow size={16}/> Workflows <ArrowRight size={15}/></Link></div></div>
      <section aria-label="Workspace metrics" className="ws-stats">
        <MetricTile label="Connected providers" value="—" detail="Authorized tools" icon={Blocks}/>
        <MetricTile label="MCP gateway" value="—" detail="Gateway status" icon={Server}/>
        <MetricTile label="Active workflows" value="—" detail="Enabled and not paused" icon={Workflow}/>
        <MetricTile label="Attention needed" value="—" detail="Approvals and recent failures" icon={ShieldAlert}/>
      </section>
      <section className="ws-quick-actions" aria-label="Quick actions">
        <div className="ws-quick-intro"><h2>Quick actions</h2><p>Jump straight into your next task.</p></div>
        <Link href="/workflows" className="ws-quick-action"><Workflow size={20} strokeWidth={1.7}/><span><strong>Build a workflow</strong><small>Automate a sequence of steps</small></span><ArrowRight size={15}/></Link>
        <Link href="/explorer" className="ws-quick-action"><Activity size={20} strokeWidth={1.7}/><span><strong>Explore tools</strong><small>Inspect available operations</small></span><ArrowRight size={15}/></Link>
        <Link href="/mcp" className="ws-quick-action"><Server size={20} strokeWidth={1.7}/><span><strong>Manage AI access</strong><small>Configure scoped MCP access</small></span><ArrowRight size={15}/></Link>
      </section>
    </div>;
  }

  if (error && !lastUpdated) {
    return (
      <div className="ab-panel mx-auto max-w-xl p-8 text-center" role="alert">
        <AlertTriangle className="mx-auto h-8 w-8 text-amber-600" />
        <h1 className="mt-4 text-xl font-semibold">Overview unavailable</h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{error}</p>
        <button
          type="button"
          onClick={() => void loadOverview()}
          disabled={refreshing}
          className="mt-5 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          <RefreshCcw className="h-4 w-4" />
          Retry loading
        </button>
      </div>
    );
  }

  const setupSteps = [
    { title: 'Connect an app', detail: 'Link a provider account.', href: '/integrations', done: connectedCount > 0, icon: Blocks },
    { title: 'Create an access token', detail: 'Give an MCP client scoped access.', href: '/mcp', done: activeTokens > 0, icon: Server },
    { title: 'Try a tool', detail: 'Inspect and run a provider tool.', href: '/explorer', done: logs.some(log => log.status === 'success'), icon: Activity },
  ];
  const setupCount = setupSteps.filter(step => step.done).length;
  const showSetup = setupCount < setupSteps.length;
  const nextStep = setupSteps.find(step => !step.done);

  return <div className="ws-overview">
    <div className="ws-overview-heading">
      <div><h1>Overview</h1><p>Manage your connections and automation.</p></div>
      <div className="ws-heading-actions"><button type="button" onClick={()=>void loadOverview()} disabled={refreshing} aria-label="Refresh overview" className="ab-secondary-button"><RefreshCcw size={15} className={refreshing?'animate-spin':''}/> Refresh</button><Link href="/workflows" className="ab-primary-button"><Workflow size={16}/> Workflows <ArrowRight size={15}/></Link></div>
    </div>
    {error && <div role="alert" className="ws-notice"><span>Could not refresh: {error}. Showing the last successful snapshot.</span><button onClick={()=>void loadOverview()} type="button">Retry</button></div>}
    {pendingApprovals>0 && <div className="ws-notice"><ShieldAlert size={18}/><span><strong>{pendingApprovals}</strong> pending approval{pendingApprovals===1?'':'s'}</span><Link href="/approvals">Review requests <ArrowRight size={15}/></Link></div>}
    {showSetup && <section className="ws-setup" aria-label="Getting Started Checklist">
      <div className="ws-setup-intro"><div><span className="ws-section-kicker">Workspace setup</span><h2>Getting Started Checklist</h2><p>Connect your first tools in a few simple steps.</p></div><div className="ws-setup-progress"><span>{setupCount} of 3 ready</span><div role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={3} aria-valuenow={setupCount}><i style={{width:(setupCount/3*100)+'%'}}/></div></div></div>
      <div className="ws-setup-steps">{setupSteps.map((step,i)=><Link key={step.href} href={step.href} className="ws-setup-step" data-done={step.done} data-next={step===nextStep}><span className="ws-setup-index">{step.done?<Check size={17}/>:<step.icon size={18} strokeWidth={1.7}/>}</span><div><small>Step {i+1}{step.done?' · Ready':''}</small><strong>{step.title}</strong><p>{step.detail}</p></div><ArrowRight size={16} className="ws-step-arrow"/></Link>)}</div>
      <p className="ws-setup-note">Setup reflects current connections, tokens and recent successful executions.</p>
    </section>}
    <section aria-label="Workspace metrics" className="ws-stats">
      <MetricTile label="Connected providers" value={`${connectedCount} / ${integrations.length}`} detail={`${totalToolsReady} authorized tools`} icon={Blocks}><div className="ws-mini-progress" aria-hidden="true"><i style={{width:progressPct+'%'}}/></div></MetricTile>
      <MetricTile label="MCP gateway" value={endpoint?.enabled?'Enabled':endpoint?'Disabled':'Not configured'} detail={`${activeTokens} active token${activeTokens===1?'':'s'} · API ${platformStatus}`} icon={Server} tone={platformStatus==='ok'&&endpoint?.enabled?'positive':'caution'}/>
      <MetricTile label="Active workflows" value={`${activeWorkflows} / ${workflows.length}`} detail="Enabled and not paused" icon={Workflow}/>
      <MetricTile label="Attention needed" value={pendingApprovals+failedLogs.length} detail={`${pendingApprovals} approvals · ${failedLogs.length} recent failures/denials`} icon={ShieldAlert} tone={pendingApprovals+failedLogs.length>0?'caution':'positive'}/>
    </section>
    <section className="ws-quick-actions" aria-label="Quick actions">
      <div className="ws-quick-intro"><h2>Quick actions</h2><p>Jump straight into your next task.</p></div>
      <Link href="/workflows" className="ws-quick-action"><Workflow size={20} strokeWidth={1.7}/><span><strong>Build a workflow</strong><small>Automate a sequence of steps</small></span><ArrowRight size={15}/></Link>
      <Link href="/explorer" className="ws-quick-action"><Activity size={20} strokeWidth={1.7}/><span><strong>Explore tools</strong><small>Inspect available operations</small></span><ArrowRight size={15}/></Link>
      <Link href="/mcp" className="ws-quick-action"><Server size={20} strokeWidth={1.7}/><span><strong>Manage AI access</strong><small>Configure scoped MCP access</small></span><ArrowRight size={15}/></Link>
    </section>
    <div className="ws-overview-grid">
      <section className="ws-section" aria-label="Provider connections"><div className="ws-section-head"><div><h2>Connections</h2><p>{connectedCount} of {integrations.length} apps connected</p></div><Link href="/integrations">Manage <ArrowRight size={14}/></Link></div>
      <div className="ws-connection-list">{integrations.map(item=>{const connected=item.connection.status==='connected';return <Link href="/integrations" key={item.provider} className="ws-connection-row"><ProviderBadge provider={item.provider} size="sm"/><div className="ws-row-name"><strong>{item.displayName}</strong><small>{connected?item.connection.externalAccountName||'Connected':item.connection.lastErrorMessage||'Not connected'}</small></div><span className="ws-connection-state" data-connected={connected}><i/>{connected?'Connected':item.connection.status}</span><ArrowRight size={14} className="ws-row-arrow"/></Link>})}</div></section>
      <section className="ws-section" aria-label="Recent executions"><div className="ws-section-head"><div><h2>Recent executions</h2><p>Latest activity across your tools</p></div><Link href="/activity">View log <ArrowRight size={14}/></Link></div>
      {logs.length===0?<div className="ws-empty"><div className="ws-empty-visual" aria-hidden="true"><Activity size={27} strokeWidth={1.4}/><span/><span/></div><h3>No executions yet</h3><p>Run a tool or workflow to see the results here.</p><Link href="/explorer" className="ab-secondary-button">Explore tools <ArrowRight size={14}/></Link></div>:<div className="ws-execution-list">{logs.slice(0,7).map(log=><Link href="/activity" key={log.id} className="ws-execution-row"><div className="ws-execution-icon">{log.status==='success'?<CheckCircle2 size={18} className="text-emerald-600 dark:text-emerald-400"/>:log.status==='approval_required'?<AlertTriangle size={18} className="text-amber-600 dark:text-amber-400"/>:<XCircle size={18} className="text-rose-600 dark:text-rose-400"/>}</div><div className="ws-row-name"><strong>{log.toolName}</strong><small>{log.source} · {log.durationMs}ms{log.safeErrorMessage?' · '+log.safeErrorMessage:''}</small></div><time dateTime={log.createdAt}>{new Date(log.createdAt).toLocaleTimeString()}</time></Link>)}</div>}
      </section>
    </div>
    {endpoint && <section className="ws-endpoint"><div className="ws-endpoint-icon"><Server size={20} strokeWidth={1.7}/></div><div className="ws-endpoint-copy"><h2>MCP endpoint</h2><code>{endpoint.url}</code></div><button type="button" className="ab-secondary-button" onClick={copyUrl} aria-label="Copy endpoint URL">{copied?<Check size={15}/>:<Copy size={15}/>} {copied?'Copied':'Copy URL'}</button><Link href="/mcp" className="ws-endpoint-link">Configure <ArrowRight size={15}/></Link></section>}
    {lastUpdated&&<p className="ws-snapshot">Last updated at {lastUpdated.toLocaleTimeString()}</p>}
  </div>;
}
