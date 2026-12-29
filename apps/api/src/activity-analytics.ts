import { redactSecrets } from '@actionbridge/shared';

export interface LatencyPercentiles {
  avgMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  maxMs: number | null;
}

export interface PermissionEvaluationDetail {
  decision: 'allowed' | 'approval_required' | 'denied' | 'rate_limited' | 'failed_after_allow';
  label: string;
  ruleSummary: string;
  endpointPolicy: {
    enabled: boolean;
    requireApproval: boolean;
  } | null;
}

export interface FailureRecommendation {
  title: string;
  detail: string;
  actionLabel?: string;
  actionHref?: string;
}

export interface FailureDiagnosis {
  explanation: string;
  recommendations: FailureRecommendation[];
}

export interface ApprovalHistoryDetail {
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
}

function nearestRankPercentile(sortedAsc: number[], percentile: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.max(
    0,
    Math.min(sortedAsc.length - 1, Math.ceil((percentile / 100) * sortedAsc.length) - 1)
  );
  return sortedAsc[idx]!;
}

export function computeLatencyPercentiles(durations: number[]): LatencyPercentiles {
  const clean = durations.filter((d) => Number.isFinite(d) && d >= 0);
  if (clean.length === 0) {
    return { avgMs: null, p50Ms: null, p95Ms: null, p99Ms: null, maxMs: null };
  }
  const sorted = [...clean].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, val) => acc + val, 0);
  return {
    avgMs: Math.round(sum / sorted.length),
    p50Ms: Math.round(nearestRankPercentile(sorted, 50)),
    p95Ms: Math.round(nearestRankPercentile(sorted, 95)),
    p99Ms: Math.round(nearestRankPercentile(sorted, 99)),
    maxMs: Math.round(sorted[sorted.length - 1]!),
  };
}

export function evaluatePermissionSummary(
  row: {
    status: string;
    errorCode: string | null;
    actionType: string;
    source: string;
    provider: string;
    toolName: string;
  },
  policy?: { enabled: boolean; requireApproval: boolean } | null
): PermissionEvaluationDetail {
  const endpointPolicy = policy
    ? { enabled: policy.enabled, requireApproval: policy.requireApproval }
    : null;

  if (row.status === 'approval_required') {
    return {
      decision: 'approval_required',
      label: 'Approval required',
      ruleSummary: `${row.actionType} operation triggered ActionBridge human-in-the-loop approval before external execution.`,
      endpointPolicy,
    };
  }

  if (row.status === 'rate_limited' || row.errorCode === 'RATE_LIMITED') {
    return {
      decision: 'rate_limited',
      label: 'Rate limited',
      ruleSummary: 'Per-minute call budget exceeded; execution was throttled before reaching the provider.',
      endpointPolicy,
    };
  }

  if (row.status === 'denied') {
    const code = row.errorCode ?? 'FORBIDDEN';
    let ruleSummary = 'Access control policy denied this execution before dispatching to the provider.';
    if (code === 'FORBIDDEN_SCOPE') {
      ruleSummary = 'Token or provider OAuth grant lacked the required scopes for this action.';
    } else if (code === 'APPROVAL_INVALID') {
      ruleSummary = 'Approval ticket was missing, expired, already consumed, or did not match exact arguments.';
    } else if (code === 'TOOL_DISABLED') {
      ruleSummary = 'Tool is disabled in the active MCP endpoint policy.';
    } else if (code === 'CLIENT_PAUSED') {
      ruleSummary = 'Requesting AI client credential or endpoint is disabled/revoked.';
    }
    return {
      decision: 'denied',
      label: 'Denied',
      ruleSummary,
      endpointPolicy,
    };
  }

  if (row.status === 'failed') {
    return {
      decision: 'failed_after_allow',
      label: 'Permitted, then failed',
      ruleSummary:
        row.errorCode === 'CONNECTION_NOT_READY'
          ? `Request passed local gate checks, but ${row.provider} connection was unavailable.`
          : `Request was permitted and validated, but execution failed (${row.errorCode ?? 'runtime error'}).`,
      endpointPolicy,
    };
  }

  return {
    decision: 'allowed',
    label: 'Allowed',
    ruleSummary:
      row.actionType === 'read'
        ? 'Read-only action permitted automatically under connected scopes and client policy.'
        : row.source === 'workflow'
          ? 'Authorized automation execution permitted with explicit workflow write authorization.'
          : 'Write action executed with verified single-use human approval.',
    endpointPolicy,
  };
}

export function diagnoseExecutionFailure(row: {
  status: string;
  provider: string;
  toolName: string;
  errorCode: string | null;
  safeErrorMessage: string | null;
  approvalId: string | null;
  workflowRunId: string | null;
  source: string;
}): FailureDiagnosis | null {
  if (row.status === 'success') return null;

  const code = row.errorCode ?? '';
  const recommendations: FailureRecommendation[] = [];
  let explanation =
    row.safeErrorMessage ?? `Execution ended with status "${row.status.replaceAll('_', ' ')}".`;

  if (row.status === 'approval_required' || code === 'APPROVAL_REQUIRED') {
    explanation =
      row.safeErrorMessage ??
      'This write or destructive action requires explicit user approval before ActionBridge executes it.';
    recommendations.push({
      title: 'Review and decide the pending approval',
      detail: 'Approve once if the target and arguments match expectations, then let the AI client retry.',
      actionLabel: 'Open Approvals',
      actionHref: row.approvalId ? `/approvals?request=${row.approvalId}` : '/approvals',
    });
  } else if (code === 'CONNECTION_NOT_READY') {
    explanation =
      row.safeErrorMessage ??
      `No active, healthy ${row.provider} connection is available for this user.`;
    recommendations.push({
      title: `Connect or reconnect ${row.provider}`,
      detail: 'Verify account connection status and run a connection health test in the Apps directory.',
      actionLabel: 'Open Apps',
      actionHref: `/integrations?app=${encodeURIComponent(row.provider)}`,
    });
  } else if (code === 'FORBIDDEN_SCOPE' || code === 'FORBIDDEN') {
    explanation =
      row.safeErrorMessage ??
      'The active credential or connection lacks permission for this tool or scope.';
    if (row.source === 'mcp') {
      recommendations.push({
        title: 'Inspect client token permissions',
        detail: 'Verify tool allowlists, provider allowlists, and token scopes on the AI Clients page.',
        actionLabel: 'Manage AI Clients',
        actionHref: '/mcp',
      });
    }
    recommendations.push({
      title: `Review granted ${row.provider} scopes`,
      detail: 'Reconnect the app with write or extended scopes enabled if this operation needs them.',
      actionLabel: 'Check app permissions',
      actionHref: `/integrations?app=${encodeURIComponent(row.provider)}`,
    });
  } else if (code === 'APPROVAL_INVALID') {
    explanation =
      row.safeErrorMessage ??
      'The supplied approval ticket is expired, denied, already consumed, or bound to different arguments.';
    recommendations.push({
      title: 'Request a fresh approval with exact arguments',
      detail: 'Approvals are single-use and hash-bound; do not alter arguments when retrying.',
      actionLabel: 'View approval history',
      actionHref: row.approvalId ? `/approvals?request=${row.approvalId}` : '/approvals',
    });
  } else if (row.status === 'rate_limited' || code === 'RATE_LIMITED') {
    explanation =
      row.safeErrorMessage ?? 'The per-minute call limit was reached for this tool or AI client token.';
    recommendations.push({
      title: 'Wait for the 60-second window or adjust rate caps',
      detail: 'Retry after the cooldown or increase the token call limit if legitimate volume is higher.',
      actionLabel: 'Review client limits',
      actionHref: '/mcp',
    });
  } else if (code === 'VALIDATION_ERROR') {
    explanation =
      row.safeErrorMessage ?? 'Input arguments failed schema validation before calling the provider.';
    recommendations.push({
      title: 'Verify required fields and formats in Tool Explorer',
      detail: 'Test the exact input schema with safe values before updating your prompt or workflow mapping.',
      actionLabel: 'Open Explorer',
      actionHref: `/explorer?tool=${encodeURIComponent(row.toolName)}`,
    });
  } else if (code === 'UPSTREAM_ERROR') {
    explanation =
      row.safeErrorMessage ??
      `${row.provider} returned an upstream error or timed out during the API call.`;
    recommendations.push({
      title: `Test ${row.provider} connection health`,
      detail: 'Check upstream token validity and connectivity before retrying write operations.',
      actionLabel: 'Check app health',
      actionHref: `/integrations?app=${encodeURIComponent(row.provider)}`,
    });
  }

  if (row.workflowRunId) {
    recommendations.push({
      title: 'Inspect the automation run trace',
      detail: 'View step outputs and recovery options without replaying completed steps.',
      actionLabel: 'Open Workflows',
      actionHref: '/workflows',
    });
  }

  if (recommendations.length === 0) {
    recommendations.push({
      title: 'Inspect inputs and tool schema',
      detail: 'Review redacted request parameters and verify tool connectivity.',
      actionLabel: 'Open Explorer',
      actionHref: `/explorer?tool=${encodeURIComponent(row.toolName)}`,
    });
  }

  return { explanation, recommendations };
}

export function buildApprovalTimeline(approval: {
  id: string;
  status: string;
  summary: string;
  riskLevel: string;
  createdAt: Date;
  decidedAt: Date | null;
  consumedAt: Date | null;
  expiresAt: Date;
}): ApprovalHistoryDetail {
  const events: Array<{ label: string; at: string }> = [
    { label: 'Approval requested', at: approval.createdAt.toISOString() },
  ];
  if (approval.decidedAt) {
    events.push({
      label:
        approval.status === 'denied'
          ? 'Request denied'
          : approval.status === 'expired'
            ? 'Marked expired'
            : 'Request approved',
      at: approval.decidedAt.toISOString(),
    });
  }
  if (approval.consumedAt) {
    events.push({
      label: 'Executed & ticket consumed',
      at: approval.consumedAt.toISOString(),
    });
  }
  return {
    id: approval.id,
    status: approval.status,
    summary: approval.summary,
    riskLevel: approval.riskLevel,
    createdAt: approval.createdAt.toISOString(),
    decidedAt: approval.decidedAt ? approval.decidedAt.toISOString() : null,
    consumedAt: approval.consumedAt ? approval.consumedAt.toISOString() : null,
    expiresAt: approval.expiresAt.toISOString(),
    href: `/approvals?request=${approval.id}`,
    events,
  };
}

export function buildUtcDaySeries(fromDate: Date, toDate: Date, maxDays = 90): string[] {
  const startUtc = Date.UTC(
    fromDate.getUTCFullYear(),
    fromDate.getUTCMonth(),
    fromDate.getUTCDate()
  );
  const endUtc = Date.UTC(toDate.getUTCFullYear(), toDate.getUTCMonth(), toDate.getUTCDate());
  const totalDays = Math.max(1, Math.floor((endUtc - startUtc) / 86_400_000) + 1);
  const cappedDays = Math.min(maxDays, totalDays);
  const firstDayMs = endUtc - (cappedDays - 1) * 86_400_000;
  const out: string[] = [];
  for (let i = 0; i < cappedDays; i++) {
    out.push(new Date(firstDayMs + i * 86_400_000).toISOString().slice(0, 10));
  }
  return out;
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  let text = String(value);
  if (/^[\t\r ]*[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n']/.test(text) && (text.includes(',') || text.includes('"') || text.includes('\n') || text.includes('\r'))) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

export function serializeActivityCsv(
  rows: Array<{
    createdAt: Date | string;
    id: string;
    provider: string;
    toolName: string;
    actionType: string;
    source: string;
    agentName: string | null;
    status: string;
    durationMs: number;
    errorCode: string | null;
    safeErrorMessage: string | null;
    approvalId: string | null;
    correlationId: string;
  }>
): string {
  const header = [
    'createdAt',
    'id',
    'provider',
    'toolName',
    'actionType',
    'source',
    'agentName',
    'status',
    'durationMs',
    'errorCode',
    'safeErrorMessage',
    'approvalId',
    'correlationId',
  ].join(',');

  const lines = rows.map((row) =>
    [
      row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
      row.id,
      row.provider,
      row.toolName,
      row.actionType,
      row.source,
      row.agentName ?? '',
      row.status,
      row.durationMs,
      row.errorCode ?? '',
      row.safeErrorMessage ?? '',
      row.approvalId ?? '',
      row.correlationId,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return [header, ...lines].join('\r\n');
}

export function safeRedactedSummary(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return redactSecrets(value) as Record<string, unknown>;
}
