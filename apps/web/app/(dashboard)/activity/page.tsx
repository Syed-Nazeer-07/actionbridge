'use client';

import { Check, ChevronDown, ChevronRight, Copy, FilterX, RefreshCw, Search, Terminal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ProviderBadge } from '@/components/ProviderIcon';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { PageSkeleton } from '@/components/Skeleton';
import { useToast } from '@/components/ToastProvider';
import { apiFetch } from '@/lib/api';

interface ExecutionLogItem {
  id: string;
  source: string;
  agentId: string | null;
  agentName: string | null;
  provider: string;
  toolName: string;
  actionType: string;
  status: string;
  durationMs: number;
  requestSummary: Record<string, unknown>;
  responseSummary: Record<string, unknown> | null;
  errorCode: string | null;
  safeErrorMessage: string | null;
  approvalId: string | null;
  correlationId: string;
  createdAt: string;
}

function executionMetadata(log:ExecutionLogItem) {
  const {provider,toolName,source,agentId,agentName,status,durationMs,errorCode,correlationId,createdAt}=log;
  return {provider,toolName,source,agentId:agentId??null,agentName:agentName??null,status,durationMs,errorCode,correlationId,createdAt};
}

const STATUS_BADGE: Record<string, string> = {
  success: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  approval_required: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  denied: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  failed: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  rate_limited: 'bg-orange-500/15 text-orange-700 dark:text-orange-300',
};

export default function ActivityPage() {
  const { toast } = useToast();
  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<ExecutionLogItem[]>('activity');
  const [result, setResult] = useState<{ search: string; logs: ExecutionLogItem[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [provider, setProvider] = useState('all');
  const [status, setStatus] = useState('all');
  const [source, setSource] = useState('all');
  const [agentId,setAgentId] = useState('all');
  const [agents,setAgents] = useState<Array<{id:string;name:string;revokedAt:string|null}>>([]);
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const request = useRef<AbortController | null>(null);
  const hasFilters = provider !== 'all' || status !== 'all' || source !== 'all' || agentId !== 'all' || query.trim() !== '';
  const search = new URLSearchParams({
    provider,
    status,
    source,
    agentId,
    limit: '75',
    ...(query.trim() ? { q: query.trim() } : {}),
  }).toString();
  const currentLogs = result?.search === search ? result.logs : !hasFilters ? snapshot : undefined;
  const logs = currentLogs ?? [];

  const loadLogs = useCallback(
    async (isRefresh = false) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setRefreshing(isRefresh);
      setLoading(!isRefresh);
      setLoadError(null);
      try {
        const res = await apiFetch<{ logs: ExecutionLogItem[]; agents: Array<{id:string;name:string;revokedAt:string|null}> }>(`/api/activity?${search}`, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setResult({ search, logs: res.logs });
          setAgents(res.agents ?? []);
          if (!hasFilters) saveSnapshot(res.logs);
        }
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : 'Unable to load activity.');
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [hasFilters, saveSnapshot, search]
  );

  useEffect(() => {
    setLoading(true);
    const timer = window.setTimeout(() => void loadLogs(), query.trim() ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      request.current?.abort();
    };
  }, [loadLogs, query]);

  const clearFilters = () => {
    setProvider('all');
    setStatus('all');
    setSource('all');
    setAgentId('all');
    setQuery('');
  };

  const copyCorrelation = async (correlationId: string) => {
    try {
      await navigator.clipboard.writeText(correlationId);
      setCopiedId(correlationId);
      toast.success('Correlation ID copied.');
      setTimeout(() => setCopiedId(null), 1500);
    } catch { toast.error('Clipboard unavailable. Select and copy the correlation ID manually.'); }
  };

  const succeeded = logs.filter((log) => log.status === 'success').length;
  const averageLatency = logs.length
    ? Math.round(logs.reduce((total, log) => total + log.durationMs, 0) / logs.length)
    : null;

  const copyExecution = async (log: ExecutionLogItem) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(executionMetadata(log), null, 2));
      toast.success('Execution metadata copied.');
    } catch {
      toast.error('Could not copy execution metadata.');
    }
  };

  const exportLoaded = () => {
    if (!currentLogs?.length) return;
    const record = {schemaVersion:1,exportedAt:new Date().toISOString(),scope:'loaded filtered events',events:currentLogs.map(executionMetadata)};
    const url = URL.createObjectURL(new Blob([JSON.stringify(record,null,2)],{type:'application/json'}));
    const link = document.createElement('a');
    link.href=url;link.download='actionbridge-activity-metadata.json';
    document.body.appendChild(link);link.click();link.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  };

  return (
    <div className="ws-page space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Activity Log</h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Review execution history across your tools. Secrets are redacted.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={loading||refreshing||!currentLogs?.length} onClick={exportLoaded}
            className="rounded-xl border border-zinc-200 px-3.5 py-2 text-xs font-medium hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:hover:bg-zinc-800">Export loaded metadata</button>
          <button
            type="button"
            disabled={loading || refreshing}
            onClick={() => void loadLogs(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium shadow-xs transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:bg-zinc-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {currentLogs && (
        <dl className="ab-panel grid grid-cols-3 gap-3 p-4 text-xs text-[var(--ab-muted-text)]" aria-label="Activity summary">
          <div><dt>Loaded events</dt><dd className="mt-1 text-lg font-semibold text-[var(--ab-text)]">{logs.length}</dd></div>
          <div><dt>Succeeded</dt><dd className="mt-1 text-lg font-semibold text-[var(--ab-text)]">{succeeded}</dd></div>
          <div><dt>Avg. latency</dt><dd className="mt-1 text-lg font-semibold text-[var(--ab-text)]">{averageLatency === null ? '—' : `${averageLatency} ms`}</dd></div>
        </dl>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/60">
        <div className="relative min-w-0 basis-full sm:flex-1">
          <Search className="absolute top-2.5 left-3 h-3.5 w-3.5 text-zinc-400" />
          <input
            type="search"
            aria-label="Search execution logs"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tools, agents, errors or IDs..."
            className="w-full rounded-xl border border-zinc-200 bg-zinc-50/70 py-2 pr-3 pl-8 text-xs outline-none focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950 dark:focus:bg-zinc-950"
          />
        </div>

        <select
          aria-label="Filter by provider"
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
          className="rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-950"
        >
          <option value="all">All providers</option>
          <option value="youtube">youtube</option>
          <option value="github">github</option>
          <option value="notion">notion</option>
          <option value="slack">slack</option>
          <option value="google-calendar">google-calendar</option>
        </select>

        <select
          aria-label="Filter by status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-950"
        >
          <option value="all">All statuses</option>
          <option value="success">success</option>
          <option value="approval_required">approval_required</option>
          <option value="denied">denied</option>
          <option value="failed">failed</option>
          <option value="rate_limited">rate_limited</option>
        </select>

        <select
          aria-label="Filter by source"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          className="rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-950"
        >
          <option value="all">All sources</option>
          <option value="mcp">mcp</option>
          <option value="explorer">explorer</option>
          <option value="workflow">workflow</option>
        </select>

        <select aria-label="Filter by agent credential" value={agentId} onChange={e=>setAgentId(e.target.value)}
          className="max-w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-950">
          <option value="all">All agent credentials</option>
          {agents.map(agent=><option key={agent.id} value={agent.id}>{agent.name}{agent.revokedAt?' (revoked)':''}</option>)}
          {agentId!=='all'&&!agents.some(agent=>agent.id===agentId)&&<option value={agentId}>Selected credential</option>}
        </select>

        {hasFilters && (
          <button
            type="button"
            onClick={clearFilters}
            className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <FilterX className="h-3.5 w-3.5" /> Clear
          </button>
        )}
      </div>

      {loadError && <div role="alert" className="ab-panel p-4 text-sm text-rose-600 dark:text-rose-300">{loadError} <button type="button" onClick={() => void loadLogs(true)} className="ml-2 underline">Retry</button></div>}
      {loading && !currentLogs ? (
        <PageSkeleton rows={4} />
      ) : loadError && !currentLogs ? null : logs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/80 p-12 text-center dark:border-zinc-800 dark:bg-zinc-900/40">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
            <Terminal className="h-6 w-6" />
          </div>
          <div className="mt-3 text-sm font-semibold">No matching execution logs found</div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Invoke tools from the Tool Explorer, Workflows, or a connected MCP client to inspect
            auditable traces here.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/60">
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
            {logs.map((log) => {
              const isOpen = expandedId === log.id;
              return (
                <div key={log.id} className="p-4 transition hover:bg-zinc-50/70 dark:hover:bg-zinc-900">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={`execution-${log.id}`}
                    onClick={() => setExpandedId(isOpen ? null : log.id)}
                    className="flex w-full flex-wrap items-center justify-between gap-2 text-left text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2.5">
                      {isOpen ? (
                        <ChevronDown className="h-4 w-4 text-zinc-400" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-zinc-400" />
                      )}
                      <span
                        className={`rounded-full px-2.5 py-0.5 font-medium ${
                          STATUS_BADGE[log.status] ??
                          'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                        }`}
                      >
                        {log.status.replaceAll('_', ' ')}
                      </span>
                      <span className="min-w-0 break-all font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                        {log.toolName}
                      </span>
                      <ProviderBadge provider={log.provider} size="sm" />
                      <span className="rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                        {log.source}
                      </span>
                      {log.source === 'mcp' && (
                        <span className="max-w-60 truncate rounded-md border border-zinc-200 px-2 py-0.5 text-[11px] dark:border-zinc-700">
                          {log.agentName ?? 'Unknown credential'}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-500">
                      <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                        {log.durationMs}ms
                      </span>
                      <time dateTime={log.createdAt}>{new Date(log.createdAt).toLocaleString()}</time>
                    </div>
                  </button>

                  {log.safeErrorMessage && (
                    <div className="mt-2 ml-6.5 rounded-lg border border-rose-500/20 bg-rose-500/5 px-3 py-1.5 text-xs text-rose-600 dark:text-rose-400">
                      {log.errorCode ? <span className="font-mono font-semibold">[{log.errorCode}] </span> : null}
                      {log.safeErrorMessage}
                    </div>
                  )}

                  {isOpen && (
                    <div id={`execution-${log.id}`} className="mt-3 min-w-0 space-y-3 border-t border-zinc-100 pt-3 dark:border-zinc-800">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-500">
                        <span>Correlation: {log.correlationId}</span>
                        {log.agentId && <button type="button" onClick={()=>{setAgentId(log.agentId!);setSource('mcp');setExpandedId(null);}} className="rounded border border-zinc-200 px-1.5 py-0.5 text-xs dark:border-zinc-700">Filter this agent</button>}
                        <button
                          type="button"
                          onClick={() => copyCorrelation(log.correlationId)}
                          className="inline-flex items-center gap-1 rounded border border-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          {copiedId === log.correlationId ? (
                            <>
                              <Check className="h-2.5 w-2.5 text-emerald-500" /> Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-2.5 w-2.5" /> Copy ID
                            </>
                          )}
                        </button>
                        <button type="button" className="ab-secondary-button" onClick={() => void copyExecution(log)}>
                          Copy execution metadata
                        </button>
                        {log.approvalId && (
                          <span className="rounded bg-amber-500/15 px-2 py-0.5 text-amber-700 dark:text-amber-300">
                            Approval: {log.approvalId}
                          </span>
                        )}
                      </div>

                      <div className="grid min-w-0 gap-3 md:grid-cols-2">
                        <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
                          <div className="border-b border-zinc-800/80 px-3 py-1.5 font-mono text-[11px] text-zinc-400">
                            Request Summary
                          </div>
                          <pre className="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-zinc-200">
                            {JSON.stringify(log.requestSummary, null, 2)}
                          </pre>
                        </div>
                        <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
                          <div className="border-b border-zinc-800/80 px-3 py-1.5 font-mono text-[11px] text-zinc-400">
                            Response Summary
                          </div>
                          <pre className="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-zinc-200">
                            {JSON.stringify(log.responseSummary ?? { errorCode: log.errorCode }, null, 2)}
                          </pre>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
