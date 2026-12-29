'use client';

import { AlertTriangle, Check, CheckCircle2, Clock, RefreshCcw, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { Tag, actionLabel, ago, type Tone } from '@/components/app/ui';
import { CLIENT_OS_LABELS, type ClientName, type ClientOs } from '@/lib/client-setup';
import { providerName } from '@/lib/provider-directory';

export interface ExpiringTokenSummary {
  id: string;
  name: string;
  tokenPrefix: string;
  expiresAt: string;
  lastUsedAt: string | null;
}

export interface OnboardingSummary {
  endpointId: string | null;
  endpointEnabled: boolean;
  endpointUrl: string | null;
  connectedProviders: Array<{
    provider: string;
    displayName: string;
    externalAccountName: string | null;
  }>;
  activeTokensCount: number;
  connectedClientsCount: number;
  expiredTokensCount: number;
  expiringTokens: ExpiringTokenSummary[];
  latestClientActivity: {
    tokenId: string;
    tokenName: string;
    lastUsedAt: string;
  } | null;
  latestMcpCall: {
    id: string;
    provider: string;
    toolName: string;
    actionType: string;
    status: string;
    durationMs: number;
    createdAt: string;
  } | null;
  latestMcpRead: {
    id: string;
    provider: string;
    toolName: string;
    durationMs: number;
    createdAt: string;
  } | null;
  latestWorkspaceRead: {
    id: string;
    provider: string;
    toolName: string;
    durationMs: number;
    createdAt: string;
  } | null;
  recommendedReadTools: Array<{
    name: string;
    title: string;
    provider: string;
    displayName: string;
    samplePrompt: string;
  }>;
}

export interface DiagnosticCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  remediation?: string;
  actionHref?: string;
  actionLabel?: string;
}

export interface RecentMcpError {
  toolName: string;
  provider: string;
  status: string;
  errorCode: string | null;
  safeErrorMessage: string | null;
  createdAt: string;
}

export interface DiagnosticsReport {
  access?: Array<{ name: string; decision: string }>;
  checkedAt: string;
  transport: string;
  sdk: string;
  endpointEnabled: boolean;
  databaseHealthy: boolean;
  activeTokensCount: number;
  connectedClientsCount?: number;
  expiredTokensCount?: number;
  expiringSoonTokens?: ExpiringTokenSummary[];
  lastClientActivityAt?: string | null;
  lastMcpSuccessAt?: string | null;
  lastMcpReadAt?: string | null;
  recentMcpErrors?: RecentMcpError[];
  checks?: DiagnosticCheck[];
  connectedProviders: string[];
  discoverableToolsCount: number;
  discoverableTools: string[];
  warnings: string[];
}

const ERROR_REMEDIATIONS: Record<string, string> = {
  UNAUTHORIZED: 'Verify your Bearer token is active (not revoked or expired) and restart your AI client after updating the config.',
  CONNECTION_NOT_READY: 'Connect or reconnect the target app in Apps before running tools against it.',
  TOOL_DISABLED: 'Turn the action on under Rules below, and confirm it is allowed on this token profile.',
  APPROVAL_REQUIRED: 'Write and destructive calls pause in Approvals. Approve once in the Approvals inbox, then ask your client to retry.',
  RATE_LIMITED: 'The token or tool reached its per-minute limit. Wait up to 60 seconds or raise the limit with Edit limits.',
  SCOPE_INSUFFICIENT: 'Reconnect the app with the required permissions before calling this action.',
};

const CHECK_TONES: Record<DiagnosticCheck['status'], { tone: Tone; label: string }> = {
  pass: { tone: 'ok', label: 'Pass' },
  warn: { tone: 'wait', label: 'Attention' },
  fail: { tone: 'deny', label: 'Failed' },
};

export function OnboardingProgressSteps({
  onboarding,
  client,
  os,
  hasRevealedToken,
  hasTestResult,
}: {
  onboarding: OnboardingSummary | null;
  client: ClientName;
  os: ClientOs;
  hasRevealedToken: boolean;
  hasTestResult: boolean;
}) {
  const hasApp = (onboarding?.connectedProviders.length ?? 0) > 0;
  const hasToken = (onboarding?.activeTokensCount ?? 0) > 0 || hasRevealedToken;
  const clientConnected = (onboarding?.connectedClientsCount ?? 0) > 0;
  const hasMcpCall = Boolean(onboarding?.latestMcpRead || onboarding?.latestMcpCall);
  const hasHarmlessTest = hasMcpCall || hasTestResult || Boolean(onboarding?.latestWorkspaceRead);
  const confirmed = hasApp && clientConnected && hasMcpCall;

  const items: Array<{
    title: string;
    detail: string;
    done: boolean;
    href?: string;
    hrefLabel?: string;
  }> = [
    {
      title: '1. Create account',
      detail: 'Workspace active',
      done: true,
    },
    {
      title: '2. Connect an app',
      detail: hasApp
        ? `${onboarding!.connectedProviders.length} app${onboarding!.connectedProviders.length === 1 ? '' : 's'} connected`
        : 'Connect GitHub, Slack, or another app',
      done: hasApp,
      href: hasApp ? undefined : '/integrations',
      hrefLabel: 'Connect app',
    },
    {
      title: '3. Select AI client',
      detail: `${client} · ${CLIENT_OS_LABELS[os]}`,
      done: true,
    },
    {
      title: '4. Configure permissions',
      detail: hasToken ? 'Scoped token configured' : 'Pick read/write scope & apps below',
      done: hasToken,
    },
    {
      title: '5. Generate config',
      detail: hasToken ? 'Copy snippet into your client' : 'Create token to populate config',
      done: hasToken,
    },
    {
      title: '6. Detect connection',
      detail: clientConnected
        ? `${onboarding?.latestClientActivity?.tokenName ?? 'Client'} active ${onboarding?.latestClientActivity ? ago(onboarding.latestClientActivity.lastUsedAt) : ''}`.trim()
        : hasToken
          ? 'Token ready — waiting for first client auth'
          : 'Requires real client auth',
      done: clientConnected,
    },
    {
      title: '7. Harmless test request',
      detail: hasMcpCall
        ? `Verified via ${actionLabel(onboarding!.latestMcpCall?.toolName ?? onboarding!.latestMcpRead!.toolName)}`
        : hasHarmlessTest
          ? 'Workspace read passed — now ask your client'
          : 'Run terminal or read test below',
      done: hasHarmlessTest,
    },
    {
      title: '8. Confirm setup',
      detail: confirmed
        ? 'Client connected & end-to-end verified'
        : 'Complete connected client + test call',
      done: confirmed,
    },
  ];

  const firstPendingIndex = items.findIndex((item) => !item.done);

  return (
    <ol className="ws-onboard-steps" aria-label="AI client onboarding progress">
      {items.map((item, idx) => {
        const state = item.done ? 'done' : idx === firstPendingIndex ? 'now' : 'later';
        return (
          <li key={item.title} data-state={state} className="ws-onboard-step">
            <div className="ws-onboard-step-head">
              <span className="ws-onboard-badge" aria-hidden="true">
                {item.done ? <Check size={11} /> : idx + 1}
              </span>
              <strong>{item.title}</strong>
            </div>
            <p className="ws-small ws-muted">{item.detail}</p>
            {item.href && item.hrefLabel && (
              <Link href={item.href} className="ws-link ws-small mt-1 inline-block">
                {item.hrefLabel}
              </Link>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function TokenLifecycleBanner({
  expiringTokens,
  expiredTokensCount,
  onRotate,
  onOpenGuide,
}: {
  expiringTokens: ExpiringTokenSummary[];
  expiredTokensCount: number;
  onRotate: (suggestedName?: string) => void;
  onOpenGuide: () => void;
}) {
  if (!expiringTokens.length && expiredTokensCount === 0) return null;

  const firstExpiring = expiringTokens[0];
  const parts: string[] = [];
  if (expiringTokens.length > 0) {
    parts.push(
      `${expiringTokens.length} active token${expiringTokens.length === 1 ? '' : 's'} expiring soon (${expiringTokens.map((t) => `${t.name} ${ago(t.expiresAt)}`).join(', ')})`
    );
  }
  if (expiredTokensCount > 0) {
    parts.push(`${expiredTokensCount} expired token${expiredTokensCount === 1 ? '' : 's'} on file`);
  }

  return (
    <div role="status" className="ws-notice" data-tone="wait">
      <Clock size={16} aria-hidden="true" />
      <div className="ws-grow">
        <strong>Token lifecycle reminder</strong>
        <p className="ws-small ws-muted ws-break">
          {parts.join('. ')}. Rotate expiring tokens and update your AI client configuration before access interrupts.
        </p>
      </div>
      <div className="ws-row !gap-2">
        <button
          type="button"
          className="ws-btn ws-btn-sm"
          onClick={() => onRotate(firstExpiring ? `${firstExpiring.name} (rotated)` : undefined)}
        >
          <RefreshCcw size={13} aria-hidden="true" />
          Rotate token
        </button>
        <button type="button" className="ws-btn ws-btn-sm" onClick={onOpenGuide}>
          Reconnection guide
        </button>
      </div>
    </div>
  );
}

export function DiagnosticsPanel({ diagnostics }: { diagnostics: DiagnosticsReport }) {
  const checks = diagnostics.checks ?? [];
  const errors = diagnostics.recentMcpErrors ?? [];

  return (
    <section className="ws-card ws-pad ws-stack" aria-label="Connection check">
      <div className="ws-between">
        <div>
          <h2>Connection check</h2>
          <p className="ws-small ws-muted">Deterministic troubleshooting across endpoint, credentials, connectivity and permissions</p>
        </div>
        <span className="ws-muted ws-small">
          {diagnostics.discoverableToolsCount} actions visible, {diagnostics.activeTokensCount} active token{diagnostics.activeTokensCount === 1 ? '' : 's'} ({diagnostics.sdk}, {diagnostics.transport})
        </span>
      </div>

      {checks.length > 0 ? (
        <ul className="ws-diag-list" aria-label="Deterministic diagnostic checks">
          {checks.map((check) => {
            const meta = CHECK_TONES[check.status];
            return (
              <li key={check.id} className="ws-diag-item" data-status={check.status}>
                <div className="ws-between !gap-2">
                  <div className="ws-row !gap-2">
                    {check.status === 'pass' ? (
                      <CheckCircle2 size={15} className="text-[var(--ab-ok)]" aria-hidden="true" />
                    ) : check.status === 'warn' ? (
                      <AlertTriangle size={15} className="text-[var(--ab-wait)]" aria-hidden="true" />
                    ) : (
                      <ShieldAlert size={15} className="text-[var(--ab-deny)]" aria-hidden="true" />
                    )}
                    <strong>{check.label}</strong>
                  </div>
                  <Tag tone={meta.tone}>{meta.label}</Tag>
                </div>
                <p className="ws-small ws-muted mt-1 ws-break">{check.detail}</p>
                {check.remediation && (
                  <p className="ws-small mt-1 ws-break">
                    <strong>Fix:</strong> {check.remediation}{' '}
                    {check.actionHref && check.actionLabel && (
                      <Link href={check.actionHref} className="ws-link">
                        {check.actionLabel}
                      </Link>
                    )}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        diagnostics.warnings.length > 0 && (
          <ul className="ws-notice !block list-disc !pl-8">
            {diagnostics.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )
      )}

      {errors.length > 0 && (
        <div className="ws-stack !gap-2">
          <h3 className="ws-small">Recent client failures (last 24 hours)</h3>
          <ul className="ws-diag-list">
            {errors.map((err, index) => (
              <li key={`${err.toolName}-${err.createdAt}-${index}`} className="ws-diag-item" data-status="fail">
                <div className="ws-between !gap-2">
                  <span className="ws-small">
                    <strong>{actionLabel(err.toolName)}</strong> ({providerName(err.provider)}) · <code>{err.errorCode ?? err.status}</code>
                  </span>
                  <span className="ws-small ws-muted">{ago(err.createdAt)}</span>
                </div>
                {err.safeErrorMessage && <p className="ws-small ws-muted mt-1 ws-break">{err.safeErrorMessage}</p>}
                {err.errorCode && ERROR_REMEDIATIONS[err.errorCode] && (
                  <p className="ws-small mt-1 ws-break">
                    <strong>Guidance:</strong> {ERROR_REMEDIATIONS[err.errorCode]}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {diagnostics.access && (
        <details>
          <summary className="font-semibold">What is allowed or blocked, and why</summary>
          <ul className="mt-2 grid max-h-64 gap-1 overflow-y-auto ws-small">
            {diagnostics.access.map((t) => (
              <li key={t.name} className="ws-between">
                <code className="ws-break">{t.name}</code>
                <span className="ws-muted">{t.decision}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {diagnostics.discoverableTools.length > 0 && (
        <div className="ws-chips">
          {diagnostics.discoverableTools.map((t) => (
            <code key={t} className="ws-tag">
              {t}
            </code>
          ))}
        </div>
      )}
    </section>
  );
}
