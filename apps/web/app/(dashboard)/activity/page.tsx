'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityAnalytics,
  type ActivityAnalyticsData,
} from '@/components/ActivityAnalytics';
import {
  ExecutionInspectorPanel,
  type ExecutionRowBase,
  type ForensicExecutionDetail,
} from '@/components/ExecutionInspectorPanel';
import { PageSkeleton } from '@/components/Skeleton';
import { useToast } from '@/components/ToastProvider';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { AppIcon, PageHeader, Tag, actionLabel, type Tone } from '@/components/app/ui';
import { apiFetch } from '@/lib/api';
import { useCustomServers } from '@/lib/custom-servers';
import { PROVIDERS } from '@/lib/provider-directory';

interface ExecutionLogItem extends ExecutionRowBase {
  workflowRunId?: string | null;
  permissionDecision?: string;
}

function executionMetadata(log: ExecutionRowBase) {
  const {
    provider,
    toolName,
    source,
    agentId,
    agentName,
    status,
    durationMs,
    errorCode,
    correlationId,
    createdAt,
  } = log;
  return {
    provider,
    toolName,
    source,
    agentId: agentId ?? null,
    agentName: agentName ?? null,
    status,
    durationMs,
    errorCode,
    correlationId,
    createdAt,
  };
}

function utcDaysAgoIso(daysAgo: number): string {
  const now = new Date();
  const target = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo)
  );
  return target.toISOString().slice(0, 10);
}

const STATUS: Record<string, { label: string; tone: Tone }> = {
  success: { label: 'Succeeded', tone: 'ok' },
  approval_required: { label: 'Needs approval', tone: 'wait' },
  rate_limited: { label: 'Rate limited', tone: 'wait' },
  denied: { label: 'Denied', tone: 'deny' },
  failed: { label: 'Failed', tone: 'deny' },
};
const SOURCES: Record<string, string> = {
  mcp: 'AI client',
  explorer: 'Try a tool',
  workflow: 'Automation',
};
const PAGE_SIZE = 75;

export default function ActivityPage() {
  const { servers } = useCustomServers();
  const { toast } = useToast();
  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<ExecutionLogItem[]>('activity');
  const [result, setResult] = useState<{
    search: string;
    logs: ExecutionLogItem[];
    total: number;
  } | null>(null);
  const [analyticsState, setAnalyticsState] = useState<{
    search: string;
    data: ActivityAnalyticsData;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [provider, setProvider] = useState('all');
  const [status, setStatus] = useState('all');
  const [source, setSource] = useState('all');
  const [actionType, setActionType] = useState('all');
  const [agentId, setAgentId] = useState('all');
  const [dateRangePreset, setDateRangePreset] = useState<'all' | '24h' | '7d' | '30d' | 'custom'>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [minDurationMs, setMinDurationMs] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [query, setQuery] = useState('');

  const [agents, setAgents] = useState<
    Array<{ id: string; name: string; revokedAt: string | null }>
  >([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailsById, setDetailsById] = useState<Record<string, ForensicExecutionDetail>>({});
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [detailErrors, setDetailErrors] = useState<Record<string, string>>({});

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'json' | 'csv' | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const request = useRef<AbortController | null>(null);
  const hasFilters =
    provider !== 'all' ||
    status !== 'all' ||
    source !== 'all' ||
    actionType !== 'all' ||
    agentId !== 'all' ||
    fromDate !== '' ||
    toDate !== '' ||
    minDurationMs.trim() !== '' ||
    errorsOnly ||
    query.trim() !== '';

  const filterParams = new URLSearchParams({
    provider,
    status,
    source,
    ...(agentId !== 'all' ? { agentId } : {}),
    ...(actionType !== 'all' ? { actionType } : {}),
    ...(fromDate ? { from: fromDate } : {}),
    ...(toDate ? { to: toDate } : {}),
    ...(minDurationMs.trim() ? { minDurationMs: minDurationMs.trim() } : {}),
    ...(errorsOnly ? { hasError: 'true' } : {}),
    ...(query.trim() ? { q: query.trim() } : {}),
  });

  const listSearch = new URLSearchParams(filterParams);
  listSearch.set('limit', String(PAGE_SIZE));
  const search = listSearch.toString();
  const analyticsSearch = filterParams.toString();

  const currentLogs =
    result?.search === search ? result.logs : !hasFilters ? snapshot : undefined;
  const totalMatching =
    result?.search === search ? result.total : currentLogs?.length ?? 0;
  const logs = currentLogs ?? [];
  const analytics =
    analyticsState?.search === analyticsSearch ? analyticsState.data : null;

  const loadLogs = useCallback(
    async (isRefresh = false) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setRefreshing(isRefresh);
      setLoading(!isRefresh);
      setLoadError(null);
      try {
        const [logsRes, analyticsRes] = await Promise.all([
          apiFetch<{
            logs: ExecutionLogItem[];
            agents: Array<{ id: string; name: string; revokedAt: string | null }>;
            total?: number;
          }>(`/api/activity?${search}`, { signal: controller.signal }),
          apiFetch<ActivityAnalyticsData>(
            `/api/activity/analytics${analyticsSearch ? `?${analyticsSearch}` : ''}`,
            { signal: controller.signal }
          ).catch(() => null),
        ]);
        if (!controller.signal.aborted) {
          setResult({
            search,
            logs: logsRes.logs,
            total: logsRes.total ?? logsRes.logs.length,
          });
          setAgents(logsRes.agents ?? []);
          if (!hasFilters) saveSnapshot(logsRes.logs);
          if (analyticsRes) {
            setAnalyticsState({ search: analyticsSearch, data: analyticsRes });
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(
            error instanceof Error ? error.message : 'Unable to load activity.'
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [analyticsSearch, hasFilters, saveSnapshot, search]
  );

  useEffect(() => {
    setLoading(true);
    const timer = window.setTimeout(
      () => void loadLogs(),
      query.trim() || minDurationMs.trim() ? 250 : 0
    );
    return () => {
      window.clearTimeout(timer);
      request.current?.abort();
    };
  }, [loadLogs, minDurationMs, query]);

  const loadMore = async () => {
    if (loadingMore || logs.length >= totalMatching) return;
    setLoadingMore(true);
    try {
      const nextParams = new URLSearchParams(filterParams);
      nextParams.set('limit', String(PAGE_SIZE));
      nextParams.set('offset', String(logs.length));
      const res = await apiFetch<{ logs: ExecutionLogItem[]; total?: number }>(
        `/api/activity?${nextParams.toString()}`
      );
      setResult((prev) => {
        if (!prev || prev.search !== search) return prev;
        const existingIds = new Set(prev.logs.map((item) => item.id));
        const merged = [
          ...prev.logs,
          ...res.logs.filter((item) => !existingIds.has(item.id)),
        ];
        return {
          search,
          logs: merged,
          total: res.total ?? merged.length,
        };
      });
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Unable to load more events.'
      );
    } finally {
      setLoadingMore(false);
    }
  };

  const inspectExecution = async (logId: string) => {
    const nextOpen = expandedId === logId ? null : logId;
    setExpandedId(nextOpen);
    if (!nextOpen || detailsById[nextOpen]) return;
    setDetailLoadingId(nextOpen);
    setDetailErrors((prev) => {
      const next = { ...prev };
      delete next[nextOpen];
      return next;
    });
    try {
      const res = await apiFetch<{ execution: ForensicExecutionDetail }>(
        `/api/activity/${nextOpen}`
      );
      setDetailsById((prev) => ({ ...prev, [nextOpen]: res.execution }));
    } catch (error) {
      setDetailErrors((prev) => ({
        ...prev,
        [nextOpen]:
          error instanceof Error
            ? error.message
            : 'Unable to load full execution details.',
      }));
    } finally {
      setDetailLoadingId((cur) => (cur === nextOpen ? null : cur));
    }
  };

  const applyPreset = (preset: 'all' | '24h' | '7d' | '30d') => {
    setDateRangePreset(preset);
    if (preset === 'all') {
      setFromDate('');
      setToDate('');
      return;
    }
    const days = preset === '24h' ? 1 : preset === '7d' ? 7 : 30;
    setFromDate(utcDaysAgoIso(days - 1));
    setToDate(utcDaysAgoIso(0));
  };

  const clearFilters = () => {
    setProvider('all');
    setStatus('all');
    setSource('all');
    setActionType('all');
    setAgentId('all');
    setDateRangePreset('all');
    setFromDate('');
    setToDate('');
    setMinDurationMs('');
    setErrorsOnly(false);
    setQuery('');
  };

  const copyCorrelation = async (correlationId: string) => {
    try {
      await navigator.clipboard.writeText(correlationId);
      setCopiedId(correlationId);
      toast.success('Correlation ID copied.');
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      toast.error(
        'Clipboard unavailable. Select and copy the correlation ID manually.'
      );
    }
  };

  const copyExecution = async (log: ExecutionRowBase) => {
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(executionMetadata(log), null, 2)
      );
      toast.success('Execution metadata copied.');
    } catch {
      toast.error('Could not copy execution metadata.');
    }
  };

  const exportFiltered = async (format: 'json' | 'csv') => {
    if (exportingFormat) return;
    setExportingFormat(format);
    try {
      const exportParams = new URLSearchParams(filterParams);
      exportParams.set('format', format);
      const url = `/api/activity/export?${exportParams.toString()}`;
      if (format === 'json') {
        const data = await apiFetch<{
          exportedCount: number;
          truncated: boolean;
        }>(url);
        const blobUrl = URL.createObjectURL(
          new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
        );
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = 'actionbridge-activity-export.json';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
        toast.success(
          `Exported ${data.exportedCount} redacted event${data.exportedCount === 1 ? '' : 's'} as JSON.`
        );
      } else {
        const res = await fetch(url, {
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
        });
        if (!res.ok) throw new Error('Unable to export CSV.');
        const csvText = await res.text();
        const blobUrl = URL.createObjectURL(
          new Blob([csvText], { type: 'text/csv;charset=utf-8' })
        );
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = 'actionbridge-activity-export.csv';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
        toast.success('Exported filtered activity as CSV.');
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Unable to export activity.'
      );
    } finally {
      setExportingFormat(null);
    }
  };

  const succeeded = logs.filter((log) => log.status === 'success').length;
  const averageLatency = logs.length
    ? Math.round(logs.reduce((total, log) => total + log.durationMs, 0) / logs.length)
    : null;

  return (
    <div className="ws-page">
      <PageHeader
        title="Activity"
        intro="Monitor every AI client and automation call, inspect permission gates, and diagnose failures. Secrets are redacted."
      >
        <button
          type="button"
          className="ws-btn"
          disabled={loading || refreshing || exportingFormat !== null || totalMatching === 0}
          onClick={() => void exportFiltered('csv')}
        >
          {exportingFormat === 'csv' ? 'Exporting…' : 'Export CSV'}
        </button>
        <button
          type="button"
          className="ws-btn"
          disabled={loading || refreshing || exportingFormat !== null || totalMatching === 0}
          onClick={() => void exportFiltered('json')}
        >
          {exportingFormat === 'json' ? 'Exporting…' : 'Export JSON'}
        </button>
        <button
          type="button"
          className="ws-btn"
          disabled={loading || refreshing}
          onClick={() => void loadLogs(true)}
        >
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </PageHeader>

      {currentLogs && (
        <ActivityAnalytics
          analytics={analytics}
          fallbackCount={logs.length}
          fallbackSucceeded={succeeded}
          fallbackAvgLatency={averageLatency}
          onSelectProvider={(selectedProvider) => {
            setProvider(selectedProvider);
            setExpandedId(null);
          }}
          onSelectClient={(selectedSource, selectedAgentId) => {
            setSource(selectedSource);
            setAgentId(selectedAgentId ?? 'all');
            setExpandedId(null);
          }}
        />
      )}

      <div className="ws-card ws-pad ws-stack !gap-3" aria-label="Activity filters">
        <div className="ws-row">
          <input
            className="ws-input ws-grow !w-auto !min-w-[220px]"
            type="search"
            aria-label="Search execution logs"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tools, clients, errors or IDs"
          />
          <select
            className="ws-input !w-auto"
            aria-label="Filter by provider"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
          >
            <option value="all">All apps</option>
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            {servers.map((server) => (
              <option key={server.id} value={server.id}>
                {server.name}
              </option>
            ))}
          </select>
          <select
            className="ws-input !w-auto"
            aria-label="Filter by status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="all">All results</option>
            {Object.entries(STATUS).map(([value, item]) => (
              <option key={value} value={value}>
                {item.label}
              </option>
            ))}
          </select>
          <select
            className="ws-input !w-auto"
            aria-label="Filter by source"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <option value="all">All sources</option>
            {Object.entries(SOURCES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select
            className="ws-input !w-auto max-w-full"
            aria-label="Filter by agent credential"
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
          >
            <option value="all">All client tokens</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
                {agent.revokedAt ? ' (revoked)' : ''}
              </option>
            ))}
            {agentId !== 'all' && !agents.some((agent) => agent.id === agentId) && (
              <option value={agentId}>Selected token</option>
            )}
          </select>
        </div>

        <div className="ws-filter-strip">
          <div className="ws-seg" role="group" aria-label="Date range">
            {(
              [
                ['all', 'All time'],
                ['24h', '24h'],
                ['7d', '7d'],
                ['30d', '30d'],
              ] as const
            ).map(([preset, label]) => (
              <button
                key={preset}
                type="button"
                aria-pressed={dateRangePreset === preset}
                onClick={() => applyPreset(preset)}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="ws-inline-field">
            <span className="ws-small ws-muted">From</span>
            <input
              type="date"
              aria-label="From date"
              className="ws-input !w-auto"
              value={fromDate}
              onChange={(e) => {
                setDateRangePreset('custom');
                setFromDate(e.target.value);
              }}
            />
          </label>
          <label className="ws-inline-field">
            <span className="ws-small ws-muted">To</span>
            <input
              type="date"
              aria-label="To date"
              className="ws-input !w-auto"
              value={toDate}
              onChange={(e) => {
                setDateRangePreset('custom');
                setToDate(e.target.value);
              }}
            />
          </label>
          <select
            className="ws-input !w-auto"
            aria-label="Filter by action type"
            value={actionType}
            onChange={(e) => setActionType(e.target.value)}
          >
            <option value="all">All action types</option>
            <option value="read">Read</option>
            <option value="write">Write</option>
            <option value="destructive">Destructive</option>
          </select>
          <input
            type="number"
            min={0}
            step={50}
            aria-label="Minimum latency in ms"
            className="ws-input !w-36"
            placeholder="Min ms"
            value={minDurationMs}
            onChange={(e) => setMinDurationMs(e.target.value)}
          />
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            aria-pressed={errorsOnly}
            onClick={() => setErrorsOnly((prev) => !prev)}
          >
            Errors only
          </button>
          {hasFilters && (
            <button type="button" className="ws-btn ws-btn-sm" onClick={clearFilters}>
              Clear
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div role="alert" className="ws-notice" data-tone="deny">
          {loadError}{' '}
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            onClick={() => void loadLogs(true)}
          >
            Retry
          </button>
        </div>
      )}

      {loading && !currentLogs ? (
        <PageSkeleton rows={4} />
      ) : loadError && !currentLogs ? null : logs.length === 0 ? (
        <div className="ws-card ws-empty">
          <h2>{hasFilters ? 'No matching activity' : 'No activity yet'}</h2>
          <p>
            {hasFilters
              ? 'Try a wider date range, search term, or clear the filters.'
              : 'The first call from your AI client, an automation or Try a tool shows up here.'}
          </p>
          {hasFilters ? (
            <button type="button" className="ws-btn" onClick={clearFilters}>
              Clear filters
            </button>
          ) : (
            <a className="ws-btn" href="/mcp">
              Connect a client
            </a>
          )}
        </div>
      ) : (
        <div className="ws-stack !gap-3">
          <div className="ws-between ws-small ws-muted">
            <span>
              Showing {logs.length} of {totalMatching} matching execution
              {totalMatching === 1 ? '' : 's'}
            </span>
          </div>
          <div className="ws-card ws-list">
            {logs.map((log) => {
              const isOpen = expandedId === log.id;
              const state = STATUS[log.status];
              return (
                <div key={log.id} className="!block !p-0">
                  <button
                    type="button"
                    className="ws-log"
                    aria-expanded={isOpen}
                    aria-controls={`execution-${log.id}`}
                    onClick={() => void inspectExecution(log.id)}
                  >
                    <AppIcon provider={log.provider} size={30} />
                    <span className="ws-grow min-w-[180px]">
                      <strong>{actionLabel(log.toolName)}</strong>
                      <span className="block ws-small ws-muted ws-break">
                        <code>{log.toolName}</code> from{' '}
                        {log.source === 'mcp'
                          ? (log.agentName ?? 'an unknown token')
                          : (SOURCES[log.source] ?? log.source)}
                        {log.accountName ? ` · ${log.accountName}` : ''}
                      </span>
                    </span>
                    <Tag tone={state?.tone}>
                      {state?.label ?? log.status.replaceAll('_', ' ')}
                    </Tag>
                    <span className="ws-small ws-muted tabular-nums">
                      {log.durationMs} ms
                    </span>
                    <time className="ws-small ws-muted" dateTime={log.createdAt}>
                      {new Date(log.createdAt).toLocaleString()}
                    </time>
                  </button>

                  {log.safeErrorMessage && (
                    <p className="ws-small ws-break px-[18px] pb-3 text-[var(--ab-deny)]">
                      {log.errorCode ? `[${log.errorCode}] ` : ''}
                      {log.safeErrorMessage}
                    </p>
                  )}

                  {isOpen && (
                    <ExecutionInspectorPanel
                      log={log}
                      detail={detailsById[log.id]}
                      detailLoading={detailLoadingId === log.id}
                      detailError={detailErrors[log.id]}
                      copiedId={copiedId}
                      onCopyCorrelation={(cid) => void copyCorrelation(cid)}
                      onCopyMetadata={(row) => void copyExecution(row)}
                      onFilterAgent={(id) => {
                        setAgentId(id);
                        setSource('mcp');
                        setExpandedId(null);
                      }}
                    />
                  )}
                </div>
              );
            })}
          </div>

          {logs.length < totalMatching && (
            <div className="flex justify-center">
              <button
                type="button"
                className="ws-btn"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? 'Loading more…' : 'Load more'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
