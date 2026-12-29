'use client';

import { useState } from 'react';
import { Bot, Layers } from 'lucide-react';
import { AppIcon, Tag } from '@/components/app/ui';
import { providerName } from '@/lib/provider-directory';

export interface ActivityAnalyticsData {
  summary: {
    totalExecutions: number;
    succeeded: number;
    failed: number;
    rejected: number;
    approvalRequired: number;
    rateLimited: number;
    successRate: number | null;
    latency: {
      avgMs: number | null;
      p50Ms: number | null;
      p95Ms: number | null;
      p99Ms: number | null;
      maxMs: number | null;
    };
  };
  topIntegrations: Array<{
    provider: string;
    total: number;
    succeeded: number;
    failed: number;
    rejected: number;
    avgMs: number;
  }>;
  topClients: Array<{
    key: string;
    label: string;
    source: string;
    agentId: string | null;
    revoked: boolean;
    total: number;
    succeeded: number;
    failed: number;
    rejected: number;
    avgMs: number;
  }>;
  executionTrends: Array<{
    date: string;
    total: number;
    succeeded: number;
    failed: number;
    rejected: number;
    approvalRequired: number;
    avgMs: number | null;
  }>;
  automationSummary: {
    totalRuns: number;
    succeededRuns: number;
    failedRuns: number;
    awaitingApprovalRuns: number;
    needsReviewRuns: number;
  };
  automationTrends: Array<{
    date: string;
    total: number;
    succeeded: number;
    failed: number;
    awaitingApproval: number;
    needsReview: number;
  }>;
  truncated: boolean;
}

export function ActivityAnalytics({
  analytics,
  fallbackCount,
  fallbackSucceeded,
  fallbackAvgLatency,
  onSelectProvider,
  onSelectClient,
}: {
  analytics: ActivityAnalyticsData | null;
  fallbackCount: number;
  fallbackSucceeded: number;
  fallbackAvgLatency: number | null;
  onSelectProvider: (provider: string) => void;
  onSelectClient: (source: string, agentId: string | null) => void;
}) {
  const [trendMode, setTrendMode] = useState<'executions' | 'automations'>('executions');

  const totalExecutions = analytics?.summary.totalExecutions ?? fallbackCount;
  const succeeded = analytics?.summary.succeeded ?? fallbackSucceeded;
  const failed = analytics?.summary.failed ?? 0;
  const rejected = analytics?.summary.rejected ?? 0;
  const avgMs = analytics ? analytics.summary.latency.avgMs : fallbackAvgLatency;
  const p50Ms = analytics?.summary.latency.p50Ms ?? null;
  const p95Ms = analytics?.summary.latency.p95Ms ?? null;
  const p99Ms = analytics?.summary.latency.p99Ms ?? null;
  const successRate = analytics?.summary.successRate ?? null;

  const maxIntegration = Math.max(1, ...(analytics?.topIntegrations.map((i) => i.total) ?? [1]));
  const maxClient = Math.max(1, ...(analytics?.topClients.map((c) => c.total) ?? [1]));

  const execTrend = analytics?.executionTrends ?? [];
  const autoTrend = analytics?.automationTrends ?? [];
  const visibleTrend = execTrend.slice(-14);
  const visibleAutoTrend = autoTrend.slice(-14);
  const maxExecDay = Math.max(1, ...visibleTrend.map((d) => d.total));
  const maxAutoDay = Math.max(1, ...visibleAutoTrend.map((d) => d.total));

  return (
    <div className="ws-stack">
      <dl className="ws-stats ws-activity-kpis" aria-label="Activity summary">
        <div>
          <dt>Total executions</dt>
          <dd className="tabular-nums">{totalExecutions}</dd>
        </div>
        <div>
          <dt>Succeeded</dt>
          <dd className="tabular-nums">
            {succeeded}
            {successRate !== null && (
              <span className="ws-kpi-sub"> ({successRate}%)</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Failed</dt>
          <dd className="tabular-nums">{failed}</dd>
        </div>
        <div>
          <dt>Rejected</dt>
          <dd className="tabular-nums">
            {rejected}
            {analytics && (analytics.summary.approvalRequired > 0 || analytics.summary.rateLimited > 0) && (
              <span className="ws-kpi-sub">
                {' '}
                · {analytics.summary.approvalRequired + analytics.summary.rateLimited} gated
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt>Avg. latency</dt>
          <dd className="tabular-nums">{avgMs === null ? '—' : `${avgMs} ms`}</dd>
        </div>
        <div>
          <dt>p50 / p95 / p99</dt>
          <dd className="tabular-nums ws-kpi-percentiles">
            {p50Ms === null ? '—' : `${p50Ms} / ${p95Ms} / ${p99Ms} ms`}
          </dd>
        </div>
      </dl>

      {analytics?.truncated && (
        <p className="ws-small ws-muted">
          Analytics summarized from the most recent 5,000 matching events. Narrow filters for exact historical totals.
        </p>
      )}

      {analytics && totalExecutions > 0 && (
        <div className="ws-analytics-grid">
          <section className="ws-card ws-pad ws-stack !gap-3" aria-label="Most-used integrations">
            <div className="ws-between">
              <div>
                <h2 className="ws-card-title">Most-used integrations</h2>
                <p className="ws-small ws-muted">Click an app to filter activity</p>
              </div>
              <Tag>{analytics.topIntegrations.length} apps</Tag>
            </div>
            <ul className="ws-bar-list">
              {analytics.topIntegrations.map((item) => {
                const width = Math.max(8, Math.round((item.total / maxIntegration) * 100));
                const errors = item.failed + item.rejected;
                return (
                  <li key={item.provider}>
                    <button
                      type="button"
                      className="ws-bar-item"
                      onClick={() => onSelectProvider(item.provider)}
                    >
                      <span className="ws-bar-head">
                        <span className="flex items-center gap-2 min-w-0">
                          <AppIcon provider={item.provider} size={22} />
                          <span className="font-semibold truncate">{providerName(item.provider)}</span>
                        </span>
                        <span className="ws-small ws-muted tabular-nums">
                          {item.total} call{item.total === 1 ? '' : 's'} · {item.avgMs} ms
                          {errors > 0 ? ` · ${errors} err` : ''}
                        </span>
                      </span>
                      <span className="ws-bar-track" aria-hidden="true">
                        <span className="ws-bar-fill" style={{ width: `${width}%` }} />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="ws-card ws-pad ws-stack !gap-3" aria-label="Most active AI clients">
            <div className="ws-between">
              <div>
                <h2 className="ws-card-title">Most active AI clients</h2>
                <p className="ws-small ws-muted">Calls grouped by credential or source</p>
              </div>
              <Tag>{analytics.topClients.length} active</Tag>
            </div>
            <ul className="ws-bar-list">
              {analytics.topClients.map((client) => {
                const width = Math.max(8, Math.round((client.total / maxClient) * 100));
                const errors = client.failed + client.rejected;
                return (
                  <li key={client.key}>
                    <button
                      type="button"
                      className="ws-bar-item"
                      onClick={() => onSelectClient(client.source, client.agentId)}
                    >
                      <span className="ws-bar-head">
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="ws-client-badge" aria-hidden="true">
                            {client.source === 'mcp' ? <Bot size={14} /> : <Layers size={14} />}
                          </span>
                          <span className="font-semibold truncate">
                            {client.label}
                            {client.revoked ? ' (revoked)' : ''}
                          </span>
                        </span>
                        <span className="ws-small ws-muted tabular-nums">
                          {client.total} call{client.total === 1 ? '' : 's'} · {client.avgMs} ms
                          {errors > 0 ? ` · ${errors} err` : ''}
                        </span>
                      </span>
                      <span className="ws-bar-track" aria-hidden="true">
                        <span className="ws-bar-fill ws-bar-fill-client" style={{ width: `${width}%` }} />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      )}

      {analytics && (totalExecutions > 0 || analytics.automationSummary.totalRuns > 0) && (
        <section className="ws-card ws-pad ws-stack !gap-3" aria-label="Execution trends">
          <div className="ws-between">
            <div>
              <h2 className="ws-card-title">Execution trends</h2>
              <p className="ws-small ws-muted">
                {trendMode === 'executions'
                  ? `Daily tool calls (${visibleTrend.length} UTC day${visibleTrend.length === 1 ? '' : 's'})`
                  : `Daily workflow runs (${analytics.automationSummary.totalRuns} total in window · ${analytics.automationSummary.succeededRuns} succeeded · ${analytics.automationSummary.failedRuns} failed)`}
              </p>
            </div>
            <div className="ws-seg" role="group" aria-label="Trend view">
              <button
                type="button"
                aria-pressed={trendMode === 'executions'}
                onClick={() => setTrendMode('executions')}
              >
                All executions
              </button>
              <button
                type="button"
                aria-pressed={trendMode === 'automations'}
                onClick={() => setTrendMode('automations')}
              >
                Automation runs
              </button>
            </div>
          </div>

          {trendMode === 'executions' ? (
            visibleTrend.length === 0 ? (
              <p className="ws-small ws-muted">No execution trend points in the selected date window.</p>
            ) : (
              <div className="ws-trend-chart" role="list" aria-label="Daily execution counts">
                {visibleTrend.map((day) => {
                  const pct = day.total > 0 ? Math.max(10, Math.round((day.total / maxExecDay) * 100)) : 4;
                  const shortDate = day.date.slice(5);
                  return (
                    <div
                      key={day.date}
                      role="listitem"
                      className="ws-trend-col"
                      title={`${day.date}: ${day.total} total (${day.succeeded} ok, ${day.failed} failed, ${day.rejected} rejected)`}
                    >
                      <span className="ws-trend-count tabular-nums">{day.total > 0 ? day.total : ''}</span>
                      <span className="ws-trend-bar-wrap" aria-hidden="true">
                        <span
                          className="ws-trend-bar"
                          data-empty={day.total === 0}
                          data-has-errors={day.failed + day.rejected > 0}
                          style={{ height: `${pct}%` }}
                        />
                      </span>
                      <span className="ws-trend-label">{shortDate}</span>
                      <span className="sr-only">
                        {day.date}: {day.total} executions ({day.succeeded} succeeded, {day.failed} failed, {day.rejected} rejected)
                      </span>
                    </div>
                  );
                })}
              </div>
            )
          ) : analytics.automationSummary.totalRuns === 0 ? (
            <p className="ws-small ws-muted">No workflow runs recorded in this date window yet.</p>
          ) : (
            <div className="ws-trend-chart" role="list" aria-label="Daily automation run counts">
              {visibleAutoTrend.map((day) => {
                const pct = day.total > 0 ? Math.max(10, Math.round((day.total / maxAutoDay) * 100)) : 4;
                const shortDate = day.date.slice(5);
                return (
                  <div
                    key={day.date}
                    role="listitem"
                    className="ws-trend-col"
                    title={`${day.date}: ${day.total} runs (${day.succeeded} ok, ${day.failed} failed, ${day.awaitingApproval} awaiting approval)`}
                  >
                    <span className="ws-trend-count tabular-nums">{day.total > 0 ? day.total : ''}</span>
                    <span className="ws-trend-bar-wrap" aria-hidden="true">
                      <span
                        className="ws-trend-bar"
                        data-empty={day.total === 0}
                        data-has-errors={day.failed > 0}
                        style={{ height: `${pct}%` }}
                      />
                    </span>
                    <span className="ws-trend-label">{shortDate}</span>
                    <span className="sr-only">
                      {day.date}: {day.total} automation runs ({day.succeeded} succeeded, {day.failed} failed)
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
