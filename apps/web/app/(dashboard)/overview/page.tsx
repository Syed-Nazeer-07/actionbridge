'use client';

import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Blocks,
  Check,
  CheckCircle2,
  Copy,
  Server,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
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

export default function OverviewPage() {
  const { toast } = useToast();
  const [integrations, setIntegrations] = useState<IntegrationItem[]>([]);
  const [endpoint, setEndpoint] = useState<EndpointItem | null>(null);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [activeTokens, setActiveTokens] = useState(0);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      apiFetch<{ integrations: IntegrationItem[] }>('/api/integrations'),
      apiFetch<{ endpoints: EndpointItem[] }>('/api/mcp/endpoints'),
      apiFetch<{ logs: ActivityLog[] }>('/api/activity?limit=12'),
      apiFetch<{ approvals: Array<{ id: string }> }>('/api/approvals?status=pending'),
      apiFetch<{ tokens: Array<{ revokedAt: string | null }> }>('/api/mcp/tokens'),
    ])
      .then(([intRes, epRes, actRes, appRes, tokRes]) => {
        setIntegrations(intRes.integrations);
        setEndpoint(epRes.endpoints[0] ?? null);
        setLogs(actRes.logs);
        setPendingApprovals(appRes.approvals.length);
        setActiveTokens(tokRes.tokens.filter((t) => !t.revokedAt).length);
      })
      .finally(() => setLoading(false));
  }, []);

  const connectedCount = integrations.filter((i) => i.connection.status === 'connected').length;
  const totalToolsReady = integrations.reduce((acc, i) => acc + i.toolsAvailableCount, 0);
  const failedLogs = logs.filter((l) => l.status === 'failed' || l.status === 'denied');
  const progressPct = integrations.length
    ? Math.round((connectedCount / integrations.length) * 100)
    : 0;

  const copyUrl = async () => {
    if (!endpoint) return;
    await navigator.clipboard.writeText(endpoint.url);
    setCopied(true);
    toast.success('Copied MCP endpoint URL.');
    setTimeout(() => setCopied(false), 1800);
  };

  if (loading) {
    return <PageSkeleton rows={3} />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Real-time status of connected providers, MCP endpoint health, and recent executions.
          </p>
        </div>
        <div className="flex gap-2.5">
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

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              Connected Providers
            </span>
            <span className="rounded-lg bg-indigo-500/10 p-1.5 text-indigo-600 dark:text-indigo-400">
              <Blocks className="h-3.5 w-3.5" />
            </span>
          </div>
          <div className="mt-2.5 text-2xl font-semibold tracking-tight">
            {connectedCount} / {integrations.length}
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
            <div
              className="h-full rounded-full bg-indigo-600 transition-all dark:bg-indigo-500"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
            {totalToolsReady} tool(s) authorized
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              MCP Gateway Status
            </span>
            <span className="rounded-lg bg-emerald-500/10 p-1.5 text-emerald-600 dark:text-emerald-400">
              <Server className="h-3.5 w-3.5" />
            </span>
          </div>
          <div className="mt-2.5 flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <span>{endpoint?.enabled ? 'Active' : 'Disabled'}</span>
          </div>
          <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {activeTokens} active client token(s)
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              Recent Executions
            </span>
            <span className="rounded-lg bg-sky-500/10 p-1.5 text-sky-600 dark:text-sky-400">
              <Activity className="h-3.5 w-3.5" />
            </span>
          </div>
          <div className="mt-2.5 text-2xl font-semibold tracking-tight">{logs.length}</div>
          <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            In latest activity window
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              Failed / Denied Actions
            </span>
            <span className="rounded-lg bg-rose-500/10 p-1.5 text-rose-600 dark:text-rose-400">
              <ShieldAlert className="h-3.5 w-3.5" />
            </span>
          </div>
          <div className="mt-2.5 text-2xl font-semibold tracking-tight">{failedLogs.length}</div>
          <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Server-enforced blocks &amp; errors
          </div>
        </div>
      </div>

      {endpoint && (
        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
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
        <div className="rounded-xl border border-dashed border-indigo-300 bg-indigo-50/40 p-6 dark:border-indigo-500/30 dark:bg-indigo-500/5">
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
        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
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

        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Recent Executions</h2>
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
