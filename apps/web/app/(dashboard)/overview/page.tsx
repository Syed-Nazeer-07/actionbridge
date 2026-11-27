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
import { useCallback, useEffect, useState } from 'react';
import { MetricTile } from '@/components/MetricTile';
import { ProviderBadge } from '@/components/ProviderIcon';
import { PageSkeleton } from '@/components/Skeleton';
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
    const response = await fetch('/health', { cache: 'no-store' });
    const data = (await response.json()) as { status?: string };
    if (data.status === 'ok' || data.status === 'degraded') return data.status;
  } catch {
    // Health status is secondary to the authenticated workspace snapshot.
  }
  return 'unavailable';
}

export default function OverviewPage() {
  const { toast } = useToast();
  const [integrations, setIntegrations] = useState<IntegrationItem[]>([]);
  const [endpoint, setEndpoint] = useState<EndpointItem | null>(null);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [activeTokens, setActiveTokens] = useState(0);
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([]);
  const [platformStatus, setPlatformStatus] = useState<'ok' | 'degraded' | 'unavailable'>('unavailable');
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);

  const loadOverview = useCallback(async () => {
    setRefreshing(true);
    try {
      const [intRes, epRes, actRes, appRes, tokRes, wfRes, healthStatus] = await Promise.all([
        apiFetch<{ integrations: IntegrationItem[] }>('/api/integrations'),
        apiFetch<{ endpoints: EndpointItem[] }>('/api/mcp/endpoints'),
        apiFetch<{ logs: ActivityLog[] }>('/api/activity?limit=12'),
        apiFetch<{ approvals: Array<{ id: string }> }>('/api/approvals?status=pending'),
        apiFetch<{ tokens: TokenSummary[] }>('/api/mcp/tokens'),
        apiFetch<{ workflows: WorkflowSummary[] }>('/api/workflows'),
        readPlatformStatus(),
      ]);
      setIntegrations(intRes.integrations);
      setEndpoint(epRes.endpoints[0] ?? null);
      setLogs(actRes.logs);
      setPendingApprovals(appRes.approvals.length);
      const now = Date.now();
      setActiveTokens(
        tokRes.tokens.filter((t) => !t.revokedAt && (!t.expiresAt || Date.parse(t.expiresAt) > now)).length
      );
      setWorkflows(wfRes.workflows);
      setPlatformStatus(healthStatus);
      setLastUpdated(new Date());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace data.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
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
    return <PageSkeleton rows={3} />;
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

  return (
    <div className="space-y-6">
      <div className="ab-overview-hero flex flex-wrap items-end justify-between gap-5">
        <div>
          <div className="ab-eyebrow mb-2 flex items-center gap-2"><span className="ab-live-dot" /> Workspace / Control center</div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Overview</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-500 dark:text-zinc-400">
            Your connected services, automation activity, and approvals in one place.
          </p>
          {lastUpdated && (
            <p className="mt-2 text-xs text-zinc-400 dark:text-zinc-500">
              Last updated at {lastUpdated.toLocaleTimeString()} · Refresh for the latest snapshot
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={refreshing}
            aria-label="Refresh overview"
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3.5 py-2 text-sm font-medium text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50 disabled:cursor-wait disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RefreshCcw className={refreshing ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
            Refresh
          </button>
          <Link
            href="/integrations"
            className="rounded-lg border border-zinc-300 bg-white px-3.5 py-2 text-sm font-medium shadow-2xs transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800"
          >
            Connect apps
          </Link>
          <Link
            href="/mcp"
            className="rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-indigo-500"
          >
            Configure MCP
          </Link>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <span>Could not refresh the snapshot: {error}. Showing previously loaded data.</span>
          <button type="button" onClick={() => void loadOverview()} className="font-semibold underline underline-offset-2">Retry</button>
        </div>
      )}

      {pendingApprovals > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-200">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              <strong>{pendingApprovals}</strong> sensitive action(s) are waiting for your explicit
              approval.
            </span>
          </div>
          <Link
            href="/approvals"
            className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
          >
            Review approvals <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}

      <div className="ab-metric-grid grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricTile
          label="Connected providers"
          value={`${connectedCount} / ${integrations.length}`}
          detail={`${totalToolsReady} provider tools authorized by available scopes`}
          icon={Blocks}
        >
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800" aria-hidden="true">
            <div className="h-full rounded-full bg-indigo-600 dark:bg-indigo-400" style={{ width: `${progressPct}%` }} />
          </div>
        </MetricTile>
        <MetricTile
          label="MCP gateway"
          value={endpoint?.enabled ? 'Enabled' : 'Disabled'}
          detail={`${activeTokens} unexpired client token(s) · API ${platformStatus}`}
          icon={Server}
          tone={platformStatus === 'ok' && endpoint?.enabled ? 'positive' : 'caution'}
        />
        <MetricTile
          label="Active workflows"
          value={`${activeWorkflows} / ${workflows.length}`}
          detail="Enabled and not paused"
          icon={Workflow}
        />
        <MetricTile
          label="Attention needed"
          value={pendingApprovals + failedLogs.length}
          detail={`${pendingApprovals} pending approval(s) · ${failedLogs.length} failed/denied in latest 12 executions`}
          icon={ShieldAlert}
          tone={pendingApprovals + failedLogs.length > 0 ? 'caution' : 'positive'}
        />
      </div>

      {endpoint && (
        <div className="ab-panel p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                <span>Streamable HTTP MCP Endpoint</span>
                <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] text-indigo-600 dark:text-indigo-300">
                  OAuth 2.1 / Bearer
                </span>
              </div>
              <div className="mt-1 truncate font-mono text-sm text-zinc-900 dark:text-zinc-100">
                {endpoint.url}
              </div>
            </div>
            <button
              type="button"
              onClick={copyUrl}
              aria-label="Copy endpoint URL"
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-xs font-medium transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? 'Copied' : 'Copy Endpoint URL'}
            </button>
          </div>
        </div>
      )}

      {connectedCount === 0 && (
        <div className="ab-onboarding rounded-xl border p-6">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Getting Started Checklist
          </h2>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
            <Link
              href="/integrations"
              className="rounded-xl border border-zinc-200 bg-white p-3.5 transition-colors hover:border-indigo-400 dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                STEP 1
              </div>
              <div className="mt-1 text-sm font-medium">Connect a Provider</div>
              <div className="mt-0.5 text-xs text-zinc-500">
                GitHub PAT/OAuth, YouTube, Notion, Slack, or Calendar
              </div>
            </Link>
            <Link
              href="/mcp"
              className="rounded-xl border border-zinc-200 bg-white p-3.5 transition-colors hover:border-indigo-400 dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                STEP 2 {activeTokens > 0 ? '· DONE' : ''}
              </div>
              <div className="mt-1 text-sm font-medium">Mint MCP Token</div>
              <div className="mt-0.5 text-xs text-zinc-500">
                Create an audience-bound client token in MCP Server
              </div>
            </Link>
            <Link
              href="/explorer"
              className="rounded-xl border border-zinc-200 bg-white p-3.5 transition-colors hover:border-indigo-400 dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                STEP 3 {logs.length > 0 ? '· DONE' : ''}
              </div>
              <div className="mt-1 text-sm font-medium">Test in Tool Explorer</div>
              <div className="mt-0.5 text-xs text-zinc-500">
                Validate arguments &amp; run live provider queries
              </div>
            </Link>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="ab-panel p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Provider Connections</h2>
            <Link
              href="/integrations"
              className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              Manage all
            </Link>
          </div>
          <div className="space-y-2.5">
            {integrations.map((item) => {
              const isConnected = item.connection.status === 'connected';
              return (
                <div
                  key={item.provider}
                  className="flex items-center justify-between rounded-xl border border-zinc-100 bg-zinc-50/50 px-3.5 py-2.5 dark:border-zinc-800/80 dark:bg-zinc-950/50"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <ProviderBadge provider={item.provider} size="sm" />
                    <div className="min-w-0">
                      <div className="text-sm font-medium">{item.displayName}</div>
                      <div className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                        {isConnected
                          ? item.connection.externalAccountName || 'Connected'
                          : item.connection.lastErrorMessage || 'Not connected'}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      isConnected
                        ? 'bg-emerald-500/15 text-emerald-700 ring-1 ring-inset ring-emerald-500/20 dark:text-emerald-300'
                        : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                    }`}
                  >
                    {item.connection.status}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="ab-panel p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Recent executions</h2>
            <Link
              href="/activity"
              className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              Full log
            </Link>
          </div>

          {logs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <Activity className="h-7 w-7 text-zinc-300 dark:text-zinc-700" />
              <p className="mt-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                No executions yet
              </p>
              <p className="mt-0.5 text-xs text-zinc-500">
                Calls from MCP clients, Tool Explorer, and Workflows appear here.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {logs.slice(0, 7).map((log) => (
                <div
                  key={log.id}
                  className="flex items-center justify-between rounded-xl border border-zinc-100 bg-zinc-50/50 px-3 py-2 text-xs dark:border-zinc-800/80 dark:bg-zinc-950/50"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {log.status === 'success' ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                    ) : log.status === 'approval_required' ? (
                      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
                    ) : (
                      <XCircle className="h-4 w-4 shrink-0 text-rose-500" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-mono font-medium">{log.toolName}</div>
                      <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                        {log.source} · {log.durationMs}ms
                        {log.safeErrorMessage ? ` · ${log.safeErrorMessage}` : ''}
                      </div>
                    </div>
                  </div>
                  <span className="ml-2 shrink-0 font-mono text-[11px] text-zinc-400">
                    {new Date(log.createdAt).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
