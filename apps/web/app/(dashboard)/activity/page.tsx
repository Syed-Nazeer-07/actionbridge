'use client';

import { useCustomServers } from '@/lib/custom-servers';
import { PROVIDERS } from '@/lib/provider-directory';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppIcon, PageHeader, Tag, actionLabel, type Tone } from '@/components/app/ui';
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

const STATUS: Record<string, { label: string; tone: Tone }> = {
  success: { label: 'Succeeded', tone: 'ok' },
  approval_required: { label: 'Needs approval', tone: 'wait' },
  rate_limited: { label: 'Rate limited', tone: 'wait' },
  denied: { label: 'Denied', tone: 'deny' },
  failed: { label: 'Failed', tone: 'deny' },
};
const SOURCES: Record<string, string> = { mcp: 'AI client', explorer: 'Try a tool', workflow: 'Automation' };

export default function ActivityPage() {
  const { servers } = useCustomServers();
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
    <div className="ws-page">
      <PageHeader title="Activity" intro="Every call your AI clients and automations make. Secrets are redacted.">
        <button type="button" className="ws-btn" disabled={loading || refreshing || !currentLogs?.length} onClick={exportLoaded}>Export</button>
        <button type="button" className="ws-btn" disabled={loading || refreshing} onClick={() => void loadLogs(true)}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>
      </PageHeader>

      {currentLogs && (
        <dl className="ws-stats" aria-label="Activity summary">
          <div><dt>Loaded events</dt><dd>{logs.length}</dd></div>
          <div><dt>Succeeded</dt><dd>{succeeded}</dd></div>
          <div><dt>Avg. latency</dt><dd>{averageLatency === null ? '—' : `${averageLatency} ms`}</dd></div>
        </dl>
      )}

      <div className="ws-row">
        <input className="ws-input ws-grow !w-auto !min-w-[220px]" type="search" aria-label="Search execution logs" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search tools, clients, errors or IDs" />
        <select className="ws-input !w-auto" aria-label="Filter by provider" value={provider} onChange={(e) => setProvider(e.target.value)}>
          <option value="all">All apps</option>
          {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          {servers.map((server) => <option key={server.id} value={server.id}>{server.name}</option>)}
        </select>
        <select className="ws-input !w-auto" aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All results</option>
          {Object.entries(STATUS).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
        </select>
        <select className="ws-input !w-auto" aria-label="Filter by source" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="all">All sources</option>
          {Object.entries(SOURCES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <select className="ws-input !w-auto max-w-full" aria-label="Filter by agent credential" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
          <option value="all">All client tokens</option>
          {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}{agent.revokedAt ? ' (revoked)' : ''}</option>)}
          {agentId !== 'all' && !agents.some((agent) => agent.id === agentId) && <option value={agentId}>Selected token</option>}
        </select>
        {hasFilters && <button type="button" className="ws-btn ws-btn-sm" onClick={clearFilters}>Clear</button>}
      </div>

      {loadError && <div role="alert" className="ws-notice" data-tone="deny">{loadError} <button type="button" className="ws-btn ws-btn-sm" onClick={() => void loadLogs(true)}>Retry</button></div>}
      {loading && !currentLogs ? (
        <PageSkeleton rows={4} />
      ) : loadError && !currentLogs ? null : logs.length === 0 ? (
        <div className="ws-card ws-empty">
          <h2>{hasFilters ? 'No matching activity' : 'No activity yet'}</h2>
          <p>{hasFilters ? 'Try a wider search or clear the filters.' : 'The first call from your AI client, an automation or Try a tool shows up here.'}</p>
          {hasFilters ? <button type="button" className="ws-btn" onClick={clearFilters}>Clear filters</button> : <a className="ws-btn" href="/mcp">Connect a client</a>}
        </div>
      ) : (
        <div className="ws-card ws-list">
          {logs.map((log) => {
            const isOpen = expandedId === log.id;
            const state = STATUS[log.status];
            return (
              <div key={log.id} className="!block !p-0">
                <button type="button" className="ws-log" aria-expanded={isOpen} aria-controls={`execution-${log.id}`} onClick={() => setExpandedId(isOpen ? null : log.id)}>
                  <AppIcon provider={log.provider} size={30} />
                  <span className="ws-grow min-w-[180px]">
                    <strong>{actionLabel(log.toolName)}</strong>
                    <span className="block ws-small ws-muted ws-break"><code>{log.toolName}</code> from {log.source === 'mcp' ? log.agentName ?? 'an unknown token' : SOURCES[log.source] ?? log.source}</span>
                  </span>
                  <Tag tone={state?.tone}>{state?.label ?? log.status.replaceAll('_', ' ')}</Tag>
                  <span className="ws-small ws-muted tabular-nums">{log.durationMs} ms</span>
                  <time className="ws-small ws-muted" dateTime={log.createdAt}>{new Date(log.createdAt).toLocaleString()}</time>
                </button>

                {log.safeErrorMessage && <p className="ws-small ws-break px-[18px] pb-3 text-[var(--ab-deny)]">{log.errorCode ? `[${log.errorCode}] ` : ''}{log.safeErrorMessage}</p>}

                {isOpen && (
                  <div id={`execution-${log.id}`} className="ws-stack border-t border-[var(--ab-border)] bg-[var(--ab-surface-muted)] p-4">
                    <div className="ws-row ws-small">
                      <span className="ws-break">Correlation: <code>{log.correlationId}</code></span>
                      {log.approvalId && <span className="ws-break">Approval: <code>{log.approvalId}</code></span>}
                      {log.agentId && <button type="button" className="ws-btn ws-btn-sm" onClick={() => { setAgentId(log.agentId!); setSource('mcp'); setExpandedId(null); }}>Filter this agent</button>}
                      <button type="button" className="ws-btn ws-btn-sm" onClick={() => copyCorrelation(log.correlationId)}>{copiedId === log.correlationId ? 'Copied' : 'Copy ID'}</button>
                      <button type="button" className="ws-btn ws-btn-sm" onClick={() => void copyExecution(log)}>Copy execution metadata</button>
                    </div>
                    <div className="ws-two">
                      <div className="min-w-0"><h3 className="ws-small mb-1">Sent</h3><pre className="ws-code">{JSON.stringify(log.requestSummary, null, 2)}</pre></div>
                      <div className="min-w-0"><h3 className="ws-small mb-1">Returned</h3><pre className="ws-code">{JSON.stringify(log.responseSummary ?? { errorCode: log.errorCode }, null, 2)}</pre></div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
