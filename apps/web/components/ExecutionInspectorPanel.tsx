'use client';

import { ShieldCheck, Wrench } from 'lucide-react';
import { Tag, type Tone } from '@/components/app/ui';
import { providerName } from '@/lib/provider-directory';

export interface ForensicExecutionDetail {
  id: string;
  source: string;
  endpointId: string | null;
  provider: string;
  toolName: string;
  actionType: string;
  status: string;
  durationMs: number;
  errorCode: string | null;
  safeErrorMessage: string | null;
  correlationId: string;
  createdAt: string;
  requestSummary: Record<string, unknown>;
  responseSummary: Record<string, unknown> | null;
  account: {
    status: string;
    authMethod: string;
    name: string | null;
    email: string | null;
  } | null;
  client: {
    agentId: string | null;
    name: string;
    revoked: boolean;
    scopes: string[];
  } | null;
  permissionEvaluation: {
    decision: string;
    label: string;
    ruleSummary: string;
    endpointPolicy: { enabled: boolean; requireApproval: boolean } | null;
  };
  approvalHistory: {
    id: string;
    status: string;
    summary: string;
    riskLevel: string;
    createdAt: string;
    decidedAt: string | null;
    consumedAt: string | null;
    expiresAt: string;
    href: string;
    events: Array<{ label: string; at: string }>;
  } | null;
  workflowContext: {
    workflowId: string;
    workflowName: string;
    runId: string;
    runStatus: string;
    triggerSource: string;
    href: string;
  } | null;
  failure: {
    explanation: string;
    recommendations: Array<{
      title: string;
      detail: string;
      actionLabel?: string;
      actionHref?: string;
    }>;
  } | null;
}

export interface ExecutionRowBase {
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
  accountName?: string | null;
}

const SOURCES: Record<string, string> = {
  mcp: 'AI client (MCP)',
  explorer: 'Tool Explorer',
  workflow: 'Automation runner',
};

function decisionTone(decision: string): Tone {
  if (decision === 'allowed') return 'ok';
  if (decision === 'denied' || decision === 'failed_after_allow') return 'deny';
  return 'wait';
}

export function ExecutionInspectorPanel({
  log,
  detail,
  detailLoading,
  detailError,
  copiedId,
  onCopyCorrelation,
  onCopyMetadata,
  onFilterAgent,
}: {
  log: ExecutionRowBase;
  detail: ForensicExecutionDetail | undefined;
  detailLoading: boolean;
  detailError: string | undefined;
  copiedId: string | null;
  onCopyCorrelation: (id: string) => void;
  onCopyMetadata: (log: ExecutionRowBase) => void;
  onFilterAgent: (agentId: string) => void;
}) {
  const reqSummary = detail?.requestSummary ?? log.requestSummary;
  const resSummary =
    detail !== undefined ? detail.responseSummary : log.responseSummary;
  const clientLabel = detail?.client
    ? `${detail.client.name}${detail.client.revoked ? ' (revoked)' : ''}`
    : log.source === 'mcp'
      ? log.agentName ?? 'AI client token'
      : SOURCES[log.source] ?? log.source;

  const accountLabel = detail?.account
    ? `${detail.account.name ?? detail.account.email ?? 'Connected'} (${detail.account.status})`
    : log.accountName ?? 'Not connected';

  return (
    <div
      id={`execution-${log.id}`}
      className="ws-stack border-t border-[var(--ab-border)] bg-[var(--ab-surface-muted)] p-4"
    >
      <div className="ws-between ws-small">
        <div className="ws-row">
          <span className="ws-break">
            Correlation: <code>{log.correlationId}</code>
          </span>
          {log.approvalId && (
            <span className="ws-break">
              Approval: <code>{log.approvalId}</code>
            </span>
          )}
        </div>
        <div className="ws-row">
          {log.agentId && (
            <button
              type="button"
              className="ws-btn ws-btn-sm"
              onClick={() => onFilterAgent(log.agentId!)}
            >
              Filter this agent
            </button>
          )}
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            onClick={() => onCopyCorrelation(log.correlationId)}
          >
            {copiedId === log.correlationId ? 'Copied' : 'Copy ID'}
          </button>
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            onClick={() => onCopyMetadata(log)}
          >
            Copy execution metadata
          </button>
        </div>
      </div>

      {detailLoading && !detail && (
        <p role="status" className="ws-small ws-muted">
          Loading permission and recovery telemetry…
        </p>
      )}
      {detailError && !detail && (
        <p role="alert" className="ws-notice" data-tone="deny">
          {detailError}
        </p>
      )}

      <dl className="ws-inspector-grid" aria-label="Execution details">
        <div>
          <dt>Timestamp</dt>
          <dd>{new Date(log.createdAt).toLocaleString()}</dd>
        </div>
        <div>
          <dt>Application & account</dt>
          <dd>
            {providerName(log.provider)} · {accountLabel}
          </dd>
        </div>
        <div>
          <dt>AI client / source</dt>
          <dd>{clientLabel}</dd>
        </div>
        <div>
          <dt>Action type & latency</dt>
          <dd className="tabular-nums">
            {log.actionType} · {log.durationMs} ms
          </dd>
        </div>
      </dl>

      {detail?.permissionEvaluation && (
        <section className="ws-inspector-box" aria-label="Permission evaluation">
          <div className="ws-between">
            <h3 className="ws-small flex items-center gap-1.5 font-semibold">
              <ShieldCheck size={15} aria-hidden="true" /> Permission evaluation
            </h3>
            <Tag tone={decisionTone(detail.permissionEvaluation.decision)}>
              {detail.permissionEvaluation.label}
            </Tag>
          </div>
          <p className="ws-small mt-1">{detail.permissionEvaluation.ruleSummary}</p>
          {detail.permissionEvaluation.endpointPolicy && (
            <p className="ws-small ws-muted mt-1">
              Endpoint policy:{' '}
              {detail.permissionEvaluation.endpointPolicy.enabled ? 'Enabled' : 'Disabled'} ·{' '}
              {detail.permissionEvaluation.endpointPolicy.requireApproval
                ? 'Requires approval'
                : 'Runs without approval prompt'}
            </p>
          )}
        </section>
      )}

      {detail?.approvalHistory && (
        <section className="ws-inspector-box" aria-label="Approval history">
          <div className="ws-between">
            <h3 className="ws-small font-semibold">Approval history</h3>
            <div className="ws-row">
              <Tag
                tone={
                  detail.approvalHistory.status === 'consumed' ||
                  detail.approvalHistory.status === 'approved'
                    ? 'ok'
                    : detail.approvalHistory.status === 'pending'
                      ? 'wait'
                      : 'deny'
                }
              >
                {detail.approvalHistory.status}
              </Tag>
              <a className="ws-link ws-small" href={detail.approvalHistory.href}>
                View approval
              </a>
            </div>
          </div>
          <p className="ws-small mt-1">{detail.approvalHistory.summary}</p>
          <ul className="ws-timeline mt-2">
            {detail.approvalHistory.events.map((ev) => (
              <li key={ev.label + ev.at} className="ws-small">
                <strong>{ev.label}</strong> · {new Date(ev.at).toLocaleString()}
              </li>
            ))}
          </ul>
        </section>
      )}

      {detail?.workflowContext && (
        <section className="ws-inspector-box" aria-label="Automation context">
          <div className="ws-between">
            <h3 className="ws-small font-semibold">
              Automation run: {detail.workflowContext.workflowName}
            </h3>
            <a className="ws-link ws-small" href={detail.workflowContext.href}>
              Inspect workflow run
            </a>
          </div>
          <p className="ws-small ws-muted mt-1">
            Run status: {detail.workflowContext.runStatus.replaceAll('_', ' ')} · Trigger:{' '}
            {detail.workflowContext.triggerSource}
          </p>
        </section>
      )}

      {detail?.failure && (
        <section className="ws-notice ws-stack !gap-2" data-tone={log.status === 'approval_required' || log.status === 'rate_limited' ? 'wait' : 'deny'} aria-label="Failure diagnosis and recovery">
          <div className="flex items-center gap-1.5">
            <Wrench size={15} aria-hidden="true" />
            <h3 className="ws-small font-semibold">Failure explanation & recovery</h3>
          </div>
          <p className="ws-small">{detail.failure.explanation}</p>
          <ul className="ws-recovery-list">
            {detail.failure.recommendations.map((rec) => (
              <li key={rec.title} className="ws-recovery-item">
                <div className="min-w-0">
                  <strong className="ws-small block">{rec.title}</strong>
                  <span className="ws-small ws-muted block">{rec.detail}</span>
                </div>
                {rec.actionHref && rec.actionLabel && (
                  <a className="ws-btn ws-btn-sm shrink-0" href={rec.actionHref}>
                    {rec.actionLabel}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="ws-two">
        <div className="min-w-0">
          <div className="ws-between mb-1">
            <h3 className="ws-small">Sent</h3>
            <span className="ws-small ws-muted">Secrets redacted</span>
          </div>
          <pre className="ws-code">{JSON.stringify(reqSummary, null, 2)}</pre>
        </div>
        <div className="min-w-0">
          <div className="ws-between mb-1">
            <h3 className="ws-small">Returned</h3>
            <span className="ws-small ws-muted">Secrets redacted</span>
          </div>
          <pre className="ws-code">
            {JSON.stringify(resSummary ?? { errorCode: log.errorCode }, null, 2)}
          </pre>
        </div>
      </div>
    </div>
  );
}
