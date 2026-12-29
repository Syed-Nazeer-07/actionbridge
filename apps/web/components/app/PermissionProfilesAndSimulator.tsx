'use client';

import { FlaskConical, Play, ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppIcon, Tag, actionLabel } from '@/components/app/ui';
import { ApiClientError, apiFetch } from '@/lib/api';

export interface PermissionProfilePreset {
  id:
    | 'research_assistant'
    | 'coding_assistant'
    | 'personal_assistant'
    | 'content_creator'
    | 'restricted_assistant'
    | 'custom';
  name: string;
  description: string;
  scopes: Array<'mcp:read' | 'mcp:tools'>;
  allowedProviders: string[];
  allowedTools: string[] | null;
  toolMode: 'inherit' | 'selected';
  maxCallsPerMinute: number;
  matchingToolCount: number;
  destructiveBlocked: boolean;
}

export interface SimulatedPermissionResult {
  toolName: string;
  title: string;
  provider: string;
  providerDisplayName: string;
  actionType: 'read' | 'write' | 'destructive';
  decision: 'allowed' | 'approval_required' | 'blocked';
  ruleCode: string;
  ruleSource: 'endpoint' | 'client_token' | 'tool_policy' | 'provider_connection' | 'approval_gate';
  explanation: string;
  connectionReady: boolean;
  effectiveCallLimit: number;
  remediationHref?: string;
  remediationLabel?: string;
}

interface SimulationResponse {
  subject: {
    kind: 'token' | 'profile' | 'custom';
    id: string;
    label: string;
    tokenPrefix?: string;
    scopes: string[];
    allowedProviders: string[];
    allowedTools: string[] | null;
    maxCallsPerMinute: number | null;
  };
  includeConnectionChecks: boolean;
  summary: {
    total: number;
    allowed: number;
    approvalRequired: number;
    blocked: number;
  };
  results: SimulatedPermissionResult[];
}

interface SimulatorTokenOption {
  id: string;
  name: string;
  tokenPrefix: string;
  revokedAt: string | null;
  expiresAt: string | null;
}

const RULE_SOURCE_LABELS: Record<SimulatedPermissionResult['ruleSource'], string> = {
  endpoint: 'Endpoint rule',
  client_token: 'Token / profile',
  tool_policy: 'Tool policy',
  provider_connection: 'App connection',
  approval_gate: 'Approval gate',
};

function decisionLabel(decision: SimulatedPermissionResult['decision']): string {
  if (decision === 'allowed') return 'Allowed';
  if (decision === 'approval_required') return 'Approval required';
  return 'Blocked';
}

function decisionTone(decision: SimulatedPermissionResult['decision']): 'ok' | 'wait' | 'deny' {
  if (decision === 'allowed') return 'ok';
  if (decision === 'approval_required') return 'wait';
  return 'deny';
}

export function PermissionProfilePicker({
  profiles,
  selectedProfileId,
  disabled,
  onApply,
  onPreview,
}: {
  profiles: PermissionProfilePreset[];
  selectedProfileId: string | null;
  disabled?: boolean;
  onApply: (profile: PermissionProfilePreset) => void;
  onPreview: (profile: PermissionProfilePreset) => void;
}) {
  if (profiles.length === 0) return null;

  return (
    <div className="ws-stack !gap-2">
      <div className="ws-between !gap-2">
        <span className="ws-small font-semibold">Reusable permission profiles</span>
        <span className="ws-small ws-muted">Apply a starting policy, then customize before creating the token.</span>
      </div>
      <div className="ws-profile-grid" role="group" aria-label="Reusable permission profiles">
        {profiles.map((profile) => {
          const selected = selectedProfileId === profile.id;
          const isReadOnly = !profile.scopes.includes('mcp:tools');
          return (
            <article key={profile.id} className="ws-profile-card" data-selected={selected || undefined}>
              <div className="ws-between !gap-2">
                <strong className="ws-small">{profile.name}</strong>
                <Tag tone={isReadOnly ? 'ok' : profile.destructiveBlocked ? 'wait' : undefined}>
                  {profile.id === 'restricted_assistant'
                    ? '0 default'
                    : isReadOnly
                      ? 'Read only'
                      : 'No destructive'}
                </Tag>
              </div>
              <p className="ws-small ws-muted">{profile.description}</p>
              <div className="ws-small ws-muted ws-profile-meta">
                <span>
                  {profile.allowedProviders.length} app{profile.allowedProviders.length === 1 ? '' : 's'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {profile.matchingToolCount} action{profile.matchingToolCount === 1 ? '' : 's'}
                </span>
                <span aria-hidden="true">·</span>
                <span>{profile.maxCallsPerMinute}/min</span>
              </div>
              <div className="ws-row !gap-2 mt-auto pt-1">
                <button
                  type="button"
                  className={selected ? 'ws-btn ws-btn-sm ws-btn-pri' : 'ws-btn ws-btn-sm'}
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => onApply(profile)}
                >
                  {selected ? 'Applied' : 'Apply'}
                  <span className="sr-only"> {profile.name}</span>
                </button>
                <button
                  type="button"
                  className="ws-btn ws-btn-sm"
                  disabled={disabled}
                  onClick={() => onPreview(profile)}
                >
                  Preview in simulator
                  <span className="sr-only"> ({profile.name})</span>
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

export function PermissionSimulatorPanel({
  endpointId,
  profiles,
  tokens,
  providerOptions,
  appName,
  subjectValue,
  onSubjectChange,
  runSignal,
  sectionRef,
}: {
  endpointId: string | null;
  profiles: PermissionProfilePreset[];
  tokens: SimulatorTokenOption[];
  providerOptions: string[];
  appName: (id: string) => string;
  subjectValue: string;
  onSubjectChange: (value: string) => void;
  runSignal: number;
  sectionRef?: React.RefObject<HTMLElement | null>;
}) {
  const [includeConnectionChecks, setIncludeConnectionChecks] = useState(true);
  const [search, setSearch] = useState('');
  const [providerFilter, setProviderFilter] = useState('all');
  const [decisionFilter, setDecisionFilter] = useState<'all' | SimulatedPermissionResult['decision']>('all');
  const [simulation, setSimulation] = useState<SimulationResponse | null>(null);
  const [autoRun, setAutoRun] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const runSimulation = useCallback(
    async (nextSubject: string, nextIncludeConnections: boolean) => {
      abortRef.current?.abort();
      setSimulation(null);
      if (!nextSubject) {
        setRunning(false);
        return;
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setRunning(true);
      setError(null);
      try {
        const body: Record<string, unknown> = {
          includeConnectionChecks: nextIncludeConnections,
        };
        if (endpointId) body.endpointId = endpointId;
        if (nextSubject.startsWith('token:')) {
          body.tokenId = nextSubject.slice('token:'.length);
        } else if (nextSubject.startsWith('profile:')) {
          body.profileId = nextSubject.slice('profile:'.length);
        }
        const res = await apiFetch<SimulationResponse>('/api/mcp/simulate', {
          method: 'POST',
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setSimulation(res);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof ApiClientError ? err.message : 'Simulation failed.');
        }
      } finally {
        if (!controller.signal.aborted) {
          setRunning(false);
        }
      }
    },
    [endpointId]
  );

  useEffect(() => {
    if (!autoRun && runSignal === 0) return;
    void runSimulation(subjectValue, includeConnectionChecks);
  }, [autoRun, includeConnectionChecks, runSignal, runSimulation, subjectValue]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const filteredResults = useMemo(() => {
    const items = simulation?.results ?? [];
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (providerFilter !== 'all' && item.provider !== providerFilter) return false;
      if (decisionFilter !== 'all' && item.decision !== decisionFilter) return false;
      if (
        q &&
        !item.toolName.toLowerCase().includes(q) &&
        !item.title.toLowerCase().includes(q) &&
        !item.providerDisplayName.toLowerCase().includes(q) &&
        !item.ruleCode.toLowerCase().includes(q) &&
        !item.explanation.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [decisionFilter, providerFilter, search, simulation?.results]);

  const nowMs = Date.now();
  const visibleTokenOptions = tokens;

  return (
    <section ref={sectionRef} className="ws-card" aria-label="Permission simulator">
      <div className="ws-card-head">
        <div>
          <div className="ws-row !gap-2">
            <FlaskConical size={16} aria-hidden="true" />
            <h2>Permission simulator</h2>
          </div>
          <p>Check what a client token or reusable profile can run before issuing credentials or changing rules.</p>
        </div>
        <Tag tone="ok">Dry run</Tag>
      </div>

      <div className="ws-stack border-t border-[var(--ab-border)] p-[18px]">
        <div className="ws-notice ws-notice-neutral">
          <p className="ws-small">
            Simulation only — no external actions are executed and no approvals or logs are created.
          </p>
        </div>

        <div className="ws-sim-controls">
          <label className="ws-field ws-grow">
            Simulate as
            <select
              className="ws-input"
              aria-label="Simulate permissions as"
              value={subjectValue}
              onChange={(e) => {
                setAutoRun(true);
                onSubjectChange(e.target.value);
              }}
            >
              <optgroup label="Permission profiles">
                {profiles.map((profile) => (
                  <option key={profile.id} value={`profile:${profile.id}`}>
                    Profile: {profile.name}
                  </option>
                ))}
              </optgroup>
              {visibleTokenOptions.length > 0 && (
                <optgroup label="Your client tokens">
                  {visibleTokenOptions.map((tok) => {
                    const expired = Boolean(tok.expiresAt && Date.parse(tok.expiresAt) <= nowMs);
                    const suffix = tok.revokedAt ? ' (revoked)' : expired ? ' (expired)' : '';
                    return (
                      <option key={tok.id} value={`token:${tok.id}`}>
                        Token: {tok.name}
                        {suffix}
                      </option>
                    );
                  })}
                </optgroup>
              )}
            </select>
          </label>

          <div className="ws-sim-action-row">
            <button
              type="button"
              className="ws-btn ws-btn-pri"
              disabled={running || !subjectValue}
              onClick={() => {
                if (autoRun) void runSimulation(subjectValue, includeConnectionChecks);
                else setAutoRun(true);
              }}
            >
              <Play size={13} aria-hidden="true" />
              {running ? 'Simulating…' : 'Run simulation'}
            </button>
          </div>
        </div>

        <label className="ws-check ws-small">
          <input
            type="checkbox"
            aria-label="Include live app connection checks"
            checked={includeConnectionChecks}
            onChange={(e) => setIncludeConnectionChecks(e.target.checked)}
          />
          <span>
            Include live app connection checks
            <span className="ws-muted"> (uncheck to inspect policy and token rules without connected OAuth accounts)</span>
          </span>
        </label>

        {error && (
          <div className="ws-notice" data-tone="deny" role="alert">
            <p className="ws-small">{error}</p>
          </div>
        )}

        {simulation && (
          <>
            <div className="ws-sim-summary" aria-live="polite">
              <div className="ws-service-item">
                <span className="ws-small ws-muted">Evaluated actions</span>
                <strong className="ws-kpi-value">{simulation.summary.total}</strong>
                <span className="ws-small ws-muted ws-break">Subject: {simulation.subject.label}</span>
              </div>
              <div className="ws-service-item">
                <span className="ws-row !gap-1.5 ws-small ws-muted">
                  <ShieldCheck size={14} aria-hidden="true" /> Allowed
                </span>
                <strong className="ws-kpi-value text-[var(--ab-ok)]">{simulation.summary.allowed}</strong>
                <span className="ws-small ws-muted">Executes directly</span>
              </div>
              <div className="ws-service-item">
                <span className="ws-row !gap-1.5 ws-small ws-muted">
                  <ShieldAlert size={14} aria-hidden="true" /> Approval required
                </span>
                <strong className="ws-kpi-value text-[var(--ab-wait)]">{simulation.summary.approvalRequired}</strong>
                <span className="ws-small ws-muted">Stops for review</span>
              </div>
              <div className="ws-service-item">
                <span className="ws-row !gap-1.5 ws-small ws-muted">
                  <ShieldOff size={14} aria-hidden="true" /> Blocked
                </span>
                <strong className="ws-kpi-value text-[var(--ab-deny)]">{simulation.summary.blocked}</strong>
                <span className="ws-small ws-muted">Denied by rule</span>
              </div>
            </div>

            <div className="ws-filter-strip">
              <input
                type="search"
                className="ws-input ws-grow max-w-sm"
                aria-label="Search simulated actions"
                placeholder="Search actions, rule codes, or reasons…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select
                className="ws-input w-auto min-w-[160px]"
                aria-label="Filter simulated actions by app"
                value={providerFilter}
                onChange={(e) => setProviderFilter(e.target.value)}
              >
                <option value="all">All apps</option>
                {providerOptions.map((id) => (
                  <option key={id} value={id}>
                    {appName(id)}
                  </option>
                ))}
              </select>
              <div className="ws-seg" role="group" aria-label="Filter simulated decisions">
                {(
                  [
                    ['all', 'All'],
                    ['allowed', 'Allowed'],
                    ['approval_required', 'Approval required'],
                    ['blocked', 'Blocked'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={decisionFilter === value}
                    onClick={() => setDecisionFilter(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filteredResults.length === 0 ? (
              <p className="ws-muted ws-small">No simulated actions match your current filters.</p>
            ) : (
              <div className="ws-scroll" role="region" aria-label="Simulated permission decisions region" tabIndex={0}>
                <table className="ws-table" aria-label="Simulated permission decisions">
                  <thead>
                    <tr>
                      <th>Action</th>
                      <th>App</th>
                      <th>Decision</th>
                      <th>Rule &amp; explanation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredResults.map((row) => (
                      <tr key={row.toolName}>
                        <td>
                          <strong>{row.title}</strong>
                          <div className="ws-row !gap-1.5 mt-0.5">
                            <code className="ws-small ws-muted">{row.toolName}</code>
                            <Tag tone={row.actionType === 'destructive' ? 'deny' : row.actionType === 'write' ? 'wait' : undefined}>
                              {actionLabel(row.actionType)}
                            </Tag>
                          </div>
                        </td>
                        <td className="ws-small">
                          <span className="ws-row !gap-1.5 !flex-nowrap">
                            <AppIcon provider={row.provider} size={18} />
                            <span>{row.providerDisplayName}</span>
                          </span>
                          <div className="ws-muted">
                            {row.connectionReady ? 'Connected' : 'Not connected'}
                          </div>
                        </td>
                        <td>
                          <Tag tone={decisionTone(row.decision)}>{decisionLabel(row.decision)}</Tag>
                        </td>
                        <td className="ws-small">
                          <div className="ws-sim-rule-meta">
                            <span className="font-semibold">{RULE_SOURCE_LABELS[row.ruleSource]}</span>
                            <code className="ws-muted">{row.ruleCode}</code>
                            <span className="ws-muted">{row.effectiveCallLimit}/min cap</span>
                          </div>
                          <p className="ws-muted ws-break mt-0.5">{row.explanation}</p>
                          {row.remediationHref && row.remediationLabel && (
                            <Link href={row.remediationHref} className="ws-link mt-1 inline-block">
                              {row.remediationLabel}
                            </Link>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
