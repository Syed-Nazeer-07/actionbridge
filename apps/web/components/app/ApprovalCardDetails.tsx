'use client';

import { AlertTriangle, Check, CheckCircle2, Clock, Copy, ExternalLink, KeyRound, Link2, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { AppIcon, Tag, actionLabel, ago, type Tone } from '@/components/app/ui';
import { providerName } from '@/lib/provider-directory';

export interface SafeResourceLink {
  label: string;
  url: string;
}

export interface ApprovalReceipt {
  executionLogId: string;
  status: string;
  executedAt: string;
  durationMs: number;
  correlationId: string;
  errorCode: string | null;
  safeErrorMessage: string | null;
  outputPreview: Record<string, unknown> | null;
  resourceLinks: SafeResourceLink[];
}

export interface ApprovalTimelineEvent {
  stage: 'requested' | 'decided' | 'executed' | 'expired';
  label: string;
  at: string;
  detail: string;
}

export interface ApprovalItem {
  id: string;
  provider: string;
  toolName: string;
  riskLevel: string;
  summary: string;
  argumentsPreview: Record<string, unknown>;
  status: string;
  requestedBySource: string;
  expiresAt: string;
  decidedAt?: string | null;
  consumedAt?: string | null;
  createdAt: string;
  directPath?: string;
  client?: {
    id: string | null;
    name: string;
    source: string;
    tokenPrefix: string | null;
  };
  account?: {
    provider: string;
    displayName: string;
    externalAccountName: string | null;
    externalAccountEmail: string | null;
    connectionStatus: string;
  };
  operation?: {
    toolName: string;
    title: string;
    description: string;
    riskLevel: string;
    irreversible: boolean;
    irreversibilityWarning: string | null;
  };
  destination?: string;
  requestedPermissions?: string[];
  expectedConsequences?: string;
  executionStatus?: string;
  receipt?: ApprovalReceipt | null;
  timeline?: ApprovalTimelineEvent[];
}

export interface WorkflowApprovalItem {
  id: string;
  runId: string;
  workflowId: string;
  workflowName: string;
  stepId: string;
  summary: string | null;
  argumentsPreview: Record<string, unknown>;
  expiresAt: string;
  decidedAt?: string | null;
  stepStatus?: string;
  runStatus?: string;
}

const SOURCE_LABELS: Record<string, string> = {
  mcp: 'MCP client',
  explorer: 'Try a tool',
  workflow: 'Automation',
};

export function formatTimeRemaining(expiresAt: string, nowMs: number): { label: string; urgent: boolean } {
  const diffSec = Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000);
  if (diffSec <= 0) return { label: 'Expired', urgent: true };
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return { label: `${hrs}h ${mins % 60}m left`, urgent: false };
  }
  if (mins > 0) {
    return { label: `${mins}m ${secs}s left`, urgent: mins < 3 };
  }
  return { label: `${secs}s left`, urgent: true };
}

export function executionBadgeMeta(item: ApprovalItem, expired: boolean): { tone: Tone | undefined; label: string } {
  if (expired && (item.status === 'pending' || item.status === 'approved')) {
    return { tone: 'deny', label: 'Expired' };
  }
  switch (item.executionStatus) {
    case 'awaiting_review':
      return { tone: 'wait', label: 'Waiting for review' };
    case 'approved_awaiting_client_retry':
      return { tone: 'ok', label: 'Approved · awaiting client retry' };
    case 'executed_succeeded':
      return { tone: 'ok', label: 'Executed · Succeeded' };
    case 'executed_failed':
      return { tone: 'deny', label: 'Executed · Failed' };
    case 'consumed':
      return { tone: 'ok', label: 'Executed' };
    case 'rejected_or_revoked':
      return { tone: 'deny', label: 'Rejected / Revoked' };
    case 'expired':
      return { tone: 'deny', label: 'Expired' };
    default:
      if (item.status === 'pending') return { tone: 'wait', label: 'Waiting for review' };
      if (item.status === 'approved') return { tone: 'ok', label: 'Approved · awaiting client retry' };
      if (item.status === 'consumed') return { tone: 'ok', label: 'Executed' };
      if (item.status === 'denied') return { tone: 'deny', label: 'Rejected / Revoked' };
      return { tone: 'deny', label: 'Expired' };
  }
}

function Fields({ value }: { value: Record<string, unknown> }) {
  const entries = Object.entries(value ?? {});
  if (!entries.length) return <p className="ws-muted ws-small">This request has no arguments.</p>;
  return (
    <dl className="ws-kv">
      {entries.map(([key, item]) => (
        <div key={key} className="contents">
          <dt>{key}</dt>
          <dd>{typeof item === 'string' ? item : JSON.stringify(item, null, 2)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ActionApprovalCard({
  item,
  nowMs,
  reviewed,
  busy,
  copiedKey,
  onToggleReviewed,
  onDecide,
  onCopy,
}: {
  item: ApprovalItem;
  nowMs: number;
  reviewed: boolean;
  busy: boolean;
  copiedKey: string | null;
  onToggleReviewed: (checked: boolean) => void;
  onDecide: (decision: 'approve' | 'deny') => void;
  onCopy: (key: string, text: string, successMessage: string) => void;
}) {
  const expired = new Date(item.expiresAt).getTime() <= nowMs;
  const open = (item.status === 'pending' || item.status === 'approved') && !expired;
  const countdown = open ? formatTimeRemaining(item.expiresAt, nowMs) : null;
  const statusMeta = executionBadgeMeta(item, expired);

  const clientName = item.client?.name ?? (SOURCE_LABELS[item.requestedBySource] ?? item.requestedBySource);
  const accountLabel = item.account?.displayName ?? providerName(item.provider);
  const accountIdentity = item.account?.externalAccountName ?? item.account?.externalAccountEmail;
  const operationTitle = item.operation?.title ?? actionLabel(item.toolName);
  const destination = item.destination ?? accountLabel;
  const permissions = item.requestedPermissions?.length ? item.requestedPermissions : [item.riskLevel];
  const irreversible = Boolean(item.operation?.irreversible || item.riskLevel === 'destructive');
  const irreversibilityWarning =
    item.operation?.irreversibilityWarning ??
    (item.riskLevel === 'destructive'
      ? 'Irreversible destructive action: permanently modified or deleted data cannot be undone by ActionBridge.'
      : null);

  const directUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${item.directPath ?? `/approvals?request=${item.id}`}`
      : item.directPath ?? `/approvals?request=${item.id}`;

  const safeLinks = (item.receipt?.resourceLinks ?? []).filter((lnk) => {
    try {
      return new URL(lnk.url).protocol === 'https:';
    } catch {
      return false;
    }
  });

  return (
    <article className="ws-card ws-pad ws-stack" aria-label={item.toolName}>
      <div className="ws-between">
        <div className="ws-row !gap-3">
          <AppIcon provider={item.provider} size={34} />
          <div>
            <h2>
              {operationTitle} in {accountLabel}
            </h2>
            <p className="ws-small ws-muted">
              Requested {ago(item.createdAt)} · Source: {SOURCE_LABELS[item.requestedBySource] ?? item.requestedBySource}
            </p>
          </div>
        </div>
        <div className="ws-row !gap-2">
          <Tag tone={statusMeta.tone}>{statusMeta.label}</Tag>
          {countdown && <Tag tone={countdown.urgent ? 'deny' : undefined}>{countdown.label}</Tag>}
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            onClick={() => onCopy(`link:${item.id}`, directUrl, 'Direct request link copied.')}
          >
            {copiedKey === `link:${item.id}` ? <Check size={13} aria-hidden="true" /> : <Link2 size={13} aria-hidden="true" />}
            {copiedKey === `link:${item.id}` ? 'Copied link' : 'Copy link'}
          </button>
        </div>
      </div>

      {irreversible && irreversibilityWarning && (
        <div role="note" className="ws-notice" data-tone={item.riskLevel === 'destructive' ? 'deny' : 'wait'}>
          {item.riskLevel === 'destructive' ? (
            <ShieldAlert size={16} aria-hidden="true" />
          ) : (
            <AlertTriangle size={16} aria-hidden="true" />
          )}
          <div className="ws-grow">
            <strong>{item.riskLevel === 'destructive' ? 'Irreversible destructive action' : 'Irreversible external action'}</strong>
            <p className="ws-small mt-0.5">{irreversibilityWarning}</p>
          </div>
        </div>
      )}

      {item.status === 'approved' && !expired && (
        <div className="ws-notice" data-tone="ok">
          <KeyRound size={16} aria-hidden="true" />
          <div className="ws-grow">
            <strong>Approved once — NOT executed yet</strong>
            <p className="ws-small mt-0.5">
              Waiting for the AI client to retry this exact operation once with <code>_approvalId=&quot;{item.id}&quot;</code>. You can revoke this unused approval below before execution.
            </p>
          </div>
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            onClick={() => onCopy(`id:${item.id}`, item.id, 'Approval ID copied.')}
          >
            {copiedKey === `id:${item.id}` ? 'Copied ID' : 'Copy approval ID'}
          </button>
        </div>
      )}

      <p className="ws-break">{item.summary}</p>

      <dl className="ws-approval-meta">
        <div>
          <dt>AI client</dt>
          <dd>
            <strong>{clientName}</strong>
            {item.client?.tokenPrefix ? <span className="ws-muted"> ({item.client.tokenPrefix}…)</span> : null}
          </dd>
        </div>
        <div>
          <dt>App &amp; account</dt>
          <dd>
            <strong>{accountLabel}</strong>
            {accountIdentity ? <span className="ws-muted"> · {accountIdentity}</span> : null}
          </dd>
        </div>
        <div>
          <dt>Operation</dt>
          <dd className="ws-row !gap-1.5">
            <code>{item.toolName}</code>
            <Tag tone={item.riskLevel === 'destructive' ? 'deny' : item.riskLevel === 'write' ? 'wait' : undefined}>
              {item.riskLevel}
            </Tag>
          </dd>
        </div>
        <div>
          <dt>Destination</dt>
          <dd className="ws-break">{destination}</dd>
        </div>
        <div>
          <dt>Requested permissions</dt>
          <dd className="ws-chips">
            {permissions.map((perm) => (
              <code key={perm} className="ws-tag">
                {perm}
              </code>
            ))}
          </dd>
        </div>
        <div>
          <dt>Expected consequences</dt>
          <dd className="ws-break">{item.expectedConsequences ?? item.summary}</dd>
        </div>
      </dl>

      <div className="ws-stack !gap-2 border-t border-[var(--ab-border)] pt-3">
        <strong className="ws-small">Relevant arguments (redacted)</strong>
        <Fields value={item.argumentsPreview} />
      </div>

      {item.receipt && (
        <section className="ws-receipt" aria-label="Execution receipt">
          <div className="ws-between">
            <div className="ws-row !gap-2">
              {item.receipt.status === 'success' ? (
                <CheckCircle2 size={16} className="text-[var(--ab-ok)]" aria-hidden="true" />
              ) : (
                <ShieldAlert size={16} className="text-[var(--ab-deny)]" aria-hidden="true" />
              )}
              <strong>Execution receipt</strong>
              <Tag tone={item.receipt.status === 'success' ? 'ok' : 'deny'}>
                {item.receipt.status === 'success' ? 'Succeeded' : 'Failed'}
              </Tag>
            </div>
            <span className="ws-small ws-muted">
              {item.receipt.durationMs} ms · {ago(item.receipt.executedAt)}
            </span>
          </div>

          {item.receipt.status !== 'success' && (
            <div role="alert" className="ws-notice mt-2" data-tone="deny">
              <div className="ws-grow">
                <strong>{item.receipt.errorCode ?? 'EXECUTION_FAILED'}</strong>
                <p className="ws-small mt-0.5 ws-break">
                  {item.receipt.safeErrorMessage ?? 'The approved execution failed before completing.'}
                </p>
              </div>
            </div>
          )}

          {safeLinks.length > 0 && (
            <div className="ws-row !gap-2 mt-2">
              {safeLinks.map((lnk) => (
                <a
                  key={lnk.url}
                  href={lnk.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ws-btn ws-btn-sm"
                >
                  <ExternalLink size={13} aria-hidden="true" />
                  {lnk.label}
                </a>
              ))}
            </div>
          )}

          <div className="ws-between mt-2 ws-small ws-muted">
            <span>Correlation ID: <code>{item.receipt.correlationId}</code></span>
            <Link href="/activity" className="ws-link">
              Inspect in Activity
            </Link>
          </div>

          {item.receipt.outputPreview && (
            <details className="ws-small mt-2">
              <summary className="font-semibold">Execution output preview (redacted)</summary>
              <pre className="ws-code mt-2" tabIndex={0} aria-label="Execution output preview">
                {JSON.stringify(item.receipt.outputPreview, null, 2)}
              </pre>
            </details>
          )}
        </section>
      )}

      {item.timeline && item.timeline.length > 0 && (
        <details className="ws-small">
          <summary className="font-semibold">Approval timeline ({item.timeline.length} events)</summary>
          <ol className="ws-timeline mt-2">
            {item.timeline.map((ev) => (
              <li key={`${ev.stage}-${ev.at}`}>
                <strong>{ev.label}</strong>
                <span className="ws-muted"> · <time dateTime={ev.at}>{new Date(ev.at).toLocaleString()}</time></span>
                <p className="ws-muted ws-break">{ev.detail}</p>
              </li>
            ))}
          </ol>
        </details>
      )}

      <details className="ws-small">
        <summary className="font-semibold">Request details and raw preview</summary>
        <dl className="ws-kv mt-3">
          <dt>Action</dt>
          <dd>
            <code>{item.toolName}</code> ({item.riskLevel})
          </dd>
          <dt>Came from</dt>
          <dd>{item.requestedBySource}</dd>
          <dt>Created</dt>
          <dd>
            <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
          </dd>
          <dt>Expires</dt>
          <dd>
            <time dateTime={item.expiresAt}>{new Date(item.expiresAt).toLocaleString()}</time>
          </dd>
          <dt>Request ID</dt>
          <dd>
            <code>{item.id}</code>
          </dd>
        </dl>
        <pre className="ws-code mt-2" tabIndex={0} aria-label="Redacted arguments preview">
          {JSON.stringify(item.argumentsPreview, null, 2)}
        </pre>
        <button
          type="button"
          className="ws-btn ws-btn-sm mt-2"
          onClick={() => onCopy(`json:${item.id}`, JSON.stringify(item.argumentsPreview, null, 2), 'Arguments preview copied.')}
        >
          <Copy size={13} aria-hidden="true" />
          {copiedKey === `json:${item.id}` ? 'Copied' : 'Copy JSON'}
        </button>
      </details>

      {item.status === 'pending' && !expired && (
        <>
          <p className="ws-small ws-muted">
            Approving lets the client send this exact request once more. Nothing changes in the external app until the client retries it.
          </p>
          <label className="ws-check">
            <input
              type="checkbox"
              checked={reviewed}
              onChange={(event) => onToggleReviewed(event.target.checked)}
            />
            I reviewed the request, including any redacted details in the original client, and authorize this exact action once.
          </label>
        </>
      )}

      {open && (
        <div className="ws-row">
          {item.status === 'pending' && (
            <button
              type="button"
              className="ws-btn ws-btn-pri"
              disabled={busy || !reviewed}
              onClick={() => onDecide('approve')}
            >
              Approve Once
            </button>
          )}
          <button type="button" className="ws-btn ws-btn-bad" disabled={busy} onClick={() => onDecide('deny')}>
            {item.status === 'approved' ? 'Revoke unused approval' : 'Reject'}
          </button>
        </div>
      )}
    </article>
  );
}

export function WorkflowApprovalCard({
  item,
  nowMs,
  reviewed,
  unavailable,
  copiedKey,
  onToggleReviewed,
  onDecide,
  onCopy,
}: {
  item: WorkflowApprovalItem;
  nowMs: number;
  reviewed: boolean;
  unavailable: boolean;
  copiedKey: string | null;
  onToggleReviewed: (checked: boolean) => void;
  onDecide: (decision: 'approve' | 'deny') => void;
  onCopy: (key: string, text: string, successMessage: string) => void;
}) {
  const expired = Date.parse(item.expiresAt) <= nowMs;
  const countdown = formatTimeRemaining(item.expiresAt, nowMs);
  const waiting = !item.decidedAt && item.stepStatus !== 'approval_denied' && item.stepStatus !== 'approval_expired' && !expired;
  const directUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/approvals?request=${item.id}`
      : `/approvals?request=${item.id}`;

  return (
    <article key={item.id} className="ws-card ws-pad ws-stack">
      <div className="ws-between">
        <div>
          <h2>Approve a write in {item.workflowName}</h2>
          <p className="ws-small ws-muted">
            Step <code>{item.stepId}</code> · Run <code>{item.runId.slice(0, 8)}</code>
          </p>
        </div>
        <div className="ws-row !gap-2">
          <Tag tone={waiting ? 'wait' : item.stepStatus === 'approval_denied' || expired ? 'deny' : 'ok'}>
            {waiting
              ? countdown.label
              : item.stepStatus === 'approval_denied'
                ? 'Declined'
                : item.stepStatus === 'approval_expired' || expired
                  ? 'Expired'
                  : 'Resumed'}
          </Tag>
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            onClick={() => onCopy(`link:${item.id}`, directUrl, 'Direct request link copied.')}
          >
            {copiedKey === `link:${item.id}` ? <Check size={13} aria-hidden="true" /> : <Link2 size={13} aria-hidden="true" />}
            {copiedKey === `link:${item.id}` ? 'Copied link' : 'Copy link'}
          </button>
        </div>
      </div>

      <p className="ws-muted ws-break">{item.summary ?? 'Review this resolved write before resuming.'}</p>

      <div className="ws-stack !gap-2 border-t border-[var(--ab-border)] pt-3">
        <strong className="ws-small">Resolved write arguments (redacted)</strong>
        <Fields value={item.argumentsPreview} />
      </div>

      <div className="ws-between ws-small ws-muted">
        <span className="ws-row !gap-1.5">
          <Clock size={13} aria-hidden="true" />
          Expires <time dateTime={item.expiresAt}>{new Date(item.expiresAt).toLocaleString()}</time>
        </span>
        <Link href={`/workflows?workflow=${item.workflowId}&run=${item.runId}`} className="ws-link">
          View workflow run
        </Link>
      </div>

      {waiting && (
        <>
          <label className="ws-check">
            <input
              type="checkbox"
              checked={reviewed}
              onChange={(event) => onToggleReviewed(event.target.checked)}
            />
            I reviewed the action and authorize this exact write once. Approval resumes the workflow; declining stops remaining steps without undoing earlier actions.
          </label>
          <div className="ws-row">
            <button
              type="button"
              className="ws-btn ws-btn-pri"
              disabled={unavailable || !reviewed}
              onClick={() => onDecide('approve')}
            >
              Approve and resume
            </button>
            <button type="button" className="ws-btn ws-btn-bad" disabled={unavailable} onClick={() => onDecide('deny')}>
              Decline and stop
            </button>
          </div>
        </>
      )}
    </article>
  );
}
