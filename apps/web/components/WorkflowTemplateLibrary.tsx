'use client';

import { CheckCircle2, FlaskConical, Play, Settings2, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Modal } from '@/components/app/Modal';
import { AppIcon, Tag } from '@/components/app/ui';
import { ApiClientError, apiFetch } from '@/lib/api';
import { TRIGGER_OPTIONS, type TriggerType } from '@/lib/workflow-triggers';

export interface EnrichedWorkflowTemplate {
  key: string;
  name: string;
  description: string;
  category?: 'Development' | 'Operations' | 'Productivity' | 'Communication' | 'Media';
  featured?: boolean;
  workflowSummary?: string;
  triggerType: TriggerType;
  triggerConfig: Record<string, unknown>;
  supportedTriggers?: TriggerType[];
  externalSetup?: string[];
  sampleTriggerPayload?: Record<string, unknown>;
  sampleFixtures?: Record<string, unknown>;
  steps: Array<Record<string, unknown>>;
  retryPolicy: { maxAttempts: number; backoffMs: number; backoffType: 'exponential' | 'fixed' };
  requiredConnections?: Array<{
    provider: string;
    displayName: string;
    connected: boolean;
    status: string;
    missingScopes: string[];
  }>;
  requiredPermissions?: Array<{
    provider: string;
    displayName: string;
    scope: string;
    granted: boolean;
  }>;
  writeStepsCount?: number;
  readyToActivate?: boolean;
}

interface PlaceholderField {
  key: string;
  stepIndex: number;
  stepName: string;
  field: string;
  defaultValue: string;
}

interface PreviewStepResult {
  id: string;
  name: string;
  status: string;
  detail?: unknown;
}

const CATEGORIES = ['All', 'Development', 'Operations', 'Productivity', 'Communication', 'Media'] as const;

function triggerLabel(triggerType: TriggerType): string {
  return TRIGGER_OPTIONS.find((opt) => opt.value === triggerType)?.label ?? triggerType;
}

function extractPlaceholders(steps: Array<Record<string, unknown>>): PlaceholderField[] {
  const fields: PlaceholderField[] = [];
  steps.forEach((step, stepIndex) => {
    if (step.type !== 'action') return;
    const mapping = step.inputMapping;
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) return;
    for (const [field, value] of Object.entries(mapping as Record<string, unknown>)) {
      if (typeof value === 'string' && value.toUpperCase().includes('REPLACE')) {
        fields.push({
          key: `${stepIndex}:${field}`,
          stepIndex,
          stepName: typeof step.name === 'string' ? step.name : `Step ${stepIndex + 1}`,
          field,
          defaultValue: value,
        });
      }
    }
  });
  return fields;
}

function applyPlaceholders(
  steps: Array<Record<string, unknown>>,
  values: Record<string, string>
): Array<Record<string, unknown>> {
  return steps.map((step, stepIndex) => {
    if (step.type !== 'action') return structuredClone(step);
    const clone = structuredClone(step);
    const mapping = (clone.inputMapping ?? {}) as Record<string, unknown>;
    for (const [field, rawVal] of Object.entries(mapping)) {
      const key = `${stepIndex}:${field}`;
      if (typeof rawVal === 'string' && key in values) {
        mapping[field] = values[key];
      }
    }
    clone.inputMapping = mapping;
    return clone;
  });
}

function triggerConfigForSelection(
  tpl: EnrichedWorkflowTemplate,
  nextTrigger: TriggerType
): Record<string, unknown> {
  if (nextTrigger === tpl.triggerType) return structuredClone(tpl.triggerConfig);
  if (nextTrigger === 'schedule') return { cron: '0 8 * * *' };
  if (nextTrigger === 'webhook_github') return { event: 'issues', action: 'opened' };
  return {};
}

function previewStatusTone(status: string): 'ok' | 'wait' | 'deny' | undefined {
  if (status === 'sample_read' || status === 'transformed' || status === 'condition_true') return 'ok';
  if (status === 'action_not_executed' || status === 'condition_false' || status === 'skipped') return 'wait';
  if (status === 'invalid_action_input') return 'deny';
  return undefined;
}

export function WorkflowTemplateLibrary({
  templates,
  onUseTemplate,
}: {
  templates: EnrichedWorkflowTemplate[];
  onUseTemplate: (tpl: EnrichedWorkflowTemplate) => void;
}) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('All');
  const [showAll, setShowAll] = useState(false);

  const [previewTpl, setPreviewTpl] = useState<EnrichedWorkflowTemplate | null>(null);
  const [customName, setCustomName] = useState('');
  const [customTrigger, setCustomTrigger] = useState<TriggerType>('manual');
  const [placeholderValues, setPlaceholderValues] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testOutput, setTestOutput] = useState<{
    providerCalls: number;
    steps: PreviewStepResult[];
  } | null>(null);

  const hasFeatured = useMemo(() => templates.some((t) => t.featured), [templates]);
  const normalizedQuery = search.trim().toLowerCase();

  const filtered = useMemo(() => {
    const matching = templates.filter((tpl) => {
      const tplCategory = tpl.category ?? 'Productivity';
      if (category !== 'All' && tplCategory !== category) return false;
      if (!normalizedQuery) return true;
      const haystacks = [
        tpl.name,
        tpl.description,
        tpl.workflowSummary ?? '',
        tplCategory,
        ...(tpl.externalSetup ?? []),
        ...(tpl.requiredConnections ?? []).map((c) => `${c.displayName} ${c.provider}`),
      ];
      return haystacks.some((h) => h.toLowerCase().includes(normalizedQuery));
    });
    if (!showAll && !normalizedQuery && category === 'All' && hasFeatured) {
      return matching.filter((tpl) => tpl.featured);
    }
    return matching;
  }, [category, hasFeatured, normalizedQuery, showAll, templates]);

  const openPreview = (tpl: EnrichedWorkflowTemplate) => {
    const placeholders = extractPlaceholders(tpl.steps);
    const initial: Record<string, string> = {};
    for (const p of placeholders) initial[p.key] = p.defaultValue;
    setPreviewTpl(tpl);
    setCustomName(tpl.name);
    setCustomTrigger(tpl.triggerType);
    setPlaceholderValues(initial);
    setTestError(null);
    setTestOutput(null);
  };

  const closePreview = () => {
    setPreviewTpl(null);
    setTestError(null);
    setTestOutput(null);
  };

  const runDryRunTest = async () => {
    if (!previewTpl || testing) return;
    setTesting(true);
    setTestError(null);
    setTestOutput(null);
    try {
      const steps = applyPlaceholders(previewTpl.steps, placeholderValues);
      const res = await apiFetch<{ providerCalls: number; steps: PreviewStepResult[] }>(
        '/api/workflows/preview',
        {
          method: 'POST',
          body: JSON.stringify({
            steps,
            payload: previewTpl.sampleTriggerPayload ?? { note: 'Sample trigger event' },
            fixtures: previewTpl.sampleFixtures ?? {},
          }),
        }
      );
      setTestOutput(res);
    } catch (err) {
      setTestError(err instanceof ApiClientError ? err.message : 'Dry-run preview failed.');
    } finally {
      setTesting(false);
    }
  };

  const customizeInBuilder = () => {
    if (!previewTpl) return;
    const customized: EnrichedWorkflowTemplate = {
      ...previewTpl,
      name: customName.trim() || previewTpl.name,
      triggerType: customTrigger,
      triggerConfig: triggerConfigForSelection(previewTpl, customTrigger),
      steps: applyPlaceholders(previewTpl.steps, placeholderValues),
    };
    closePreview();
    onUseTemplate(customized);
  };

  if (templates.length === 0) return null;

  const activePlaceholders = previewTpl ? extractPlaceholders(previewTpl.steps) : [];
  const supportedTriggers = previewTpl?.supportedTriggers?.length
    ? previewTpl.supportedTriggers
    : previewTpl
      ? [previewTpl.triggerType]
      : [];

  return (
    <section className="ws-stack !gap-3" aria-label="Ready-made automations">
      <div className="ws-between !gap-2">
        <div className="ws-row !gap-2">
          <h2>Automation template library</h2>
          <Tag>{templates.length} templates</Tag>
        </div>
        {!normalizedQuery && category === 'All' && hasFeatured && templates.length > 8 && (
          <button
            type="button"
            className="ws-link ws-small"
            onClick={() => setShowAll((v) => !v)}
          >
            {showAll ? 'Show featured' : `View all ${templates.length}`}
          </button>
        )}
      </div>

      <div className="ws-stack !gap-2">
        <div className="ws-row">
          <input
            type="search"
            className="ws-input ws-grow !w-auto min-w-[200px] max-w-md"
            aria-label="Search templates"
            placeholder="Search templates by app, trigger, or workflow…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="ws-seg" role="group" aria-label="Template category">
            {CATEGORIES.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={category === value}
                onClick={() => setCategory(value)}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="ws-card ws-empty">
          <p>No automation templates match your filters.</p>
          <button
            type="button"
            className="ws-btn"
            onClick={() => {
              setSearch('');
              setCategory('All');
            }}
          >
            Clear template filters
          </button>
        </div>
      ) : (
        <div className="ws-template-grid">
          {filtered.map((tpl) => {
            const conns = tpl.requiredConnections ?? [];
            const missingCount = conns.filter((c) => !c.connected || c.missingScopes.length > 0).length;
            const setupCount = tpl.externalSetup?.length ?? 0;
            const writeCount = tpl.writeStepsCount ?? 0;
            return (
              <article key={tpl.key} aria-label={tpl.name} className="ws-card ws-template-card">
                <div className="ws-between !gap-2">
                  <h3>{tpl.name}</h3>
                  <div className="ws-row !gap-1.5">
                    {tpl.category && <Tag>{tpl.category}</Tag>}
                    <Tag tone={tpl.readyToActivate ? 'ok' : 'wait'}>
                      {tpl.readyToActivate
                        ? 'Ready'
                        : `${missingCount} app${missingCount === 1 ? '' : 's'} needed`}
                    </Tag>
                  </div>
                </div>

                {tpl.workflowSummary && (
                  <p className="ws-template-flow ws-small font-semibold">{tpl.workflowSummary}</p>
                )}
                <p className="ws-small ws-muted">{tpl.description}</p>

                <div className="ws-chips">
                  {conns.map((c) => (
                    <span
                      key={c.provider}
                      className="ws-tag"
                      data-tone={c.connected && c.missingScopes.length === 0 ? 'ok' : undefined}
                    >
                      <AppIcon provider={c.provider} size={16} />
                      <span>{c.displayName}</span>
                    </span>
                  ))}
                </div>

                <div className="ws-small ws-muted ws-profile-meta">
                  <span>{triggerLabel(tpl.triggerType)}</span>
                  {tpl.supportedTriggers && tpl.supportedTriggers.length > 1 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{tpl.supportedTriggers.length} triggers</span>
                    </>
                  )}
                  {writeCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        {writeCount} approval-gated write{writeCount === 1 ? '' : 's'}
                      </span>
                    </>
                  )}
                  {setupCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{setupCount} setup note{setupCount === 1 ? '' : 's'}</span>
                    </>
                  )}
                </div>

                <div className="ws-row !gap-2 mt-auto pt-1">
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm"
                    onClick={() => openPreview(tpl)}
                  >
                    Preview and test
                    <span className="sr-only"> {tpl.name}</span>
                  </button>
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm ws-btn-pri ml-auto"
                    onClick={() => onUseTemplate(tpl)}
                  >
                    Use this
                    <span className="sr-only">: {tpl.name}</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {previewTpl && (
        <Modal variant="drawer" label={`Preview template: ${previewTpl.name}`} onClose={closePreview}>
          <div className="ws-stack">
            <div className="ws-between !gap-2">
              <div className="min-w-0">
                <h2>{previewTpl.name}</h2>
                {previewTpl.workflowSummary && (
                  <p className="ws-template-flow ws-small font-semibold mt-0.5">
                    {previewTpl.workflowSummary}
                  </p>
                )}
              </div>
              <button type="button" className="ws-btn ws-btn-sm" onClick={closePreview}>
                Close
              </button>
            </div>

            <p className="ws-small ws-muted">{previewTpl.description}</p>

            <section className="ws-drawer-section" aria-label="Template required connections">
              <h3 className="ws-small font-semibold">Required connections</h3>
              <ul className="ws-template-steps-list mt-2">
                {(previewTpl.requiredConnections ?? []).map((c) => {
                  const ready = c.connected && c.missingScopes.length === 0;
                  return (
                    <li key={c.provider} className="ws-between !gap-2">
                      <span className="ws-row !gap-2">
                        <AppIcon provider={c.provider} size={20} />
                        <span className="ws-small font-semibold">{c.displayName}</span>
                      </span>
                      <span className="ws-row !gap-2">
                        <Tag tone={ready ? 'ok' : 'wait'}>
                          {ready ? 'Connected' : c.connected ? 'Missing scopes' : 'Not connected'}
                        </Tag>
                        {!ready && (
                          <Link href={`/integrations?app=${encodeURIComponent(c.provider)}`} className="ws-link ws-small">
                            Connect
                          </Link>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>

            {(previewTpl.requiredPermissions ?? []).length > 0 && (
              <section className="ws-drawer-section" aria-label="Template required permissions">
                <h3 className="ws-small font-semibold">Required permissions</h3>
                <div className="ws-chips mt-2">
                  {(previewTpl.requiredPermissions ?? []).map((perm) => (
                    <code
                      key={`${perm.provider}:${perm.scope}`}
                      className="ws-tag ws-break"
                      data-tone={perm.granted ? 'ok' : undefined}
                    >
                      {perm.displayName}: {perm.scope}
                    </code>
                  ))}
                </div>
              </section>
            )}

            {(previewTpl.externalSetup ?? []).length > 0 && (
              <section className="ws-drawer-section" aria-label="External setup requirements">
                <h3 className="ws-small font-semibold">External setup requirements</h3>
                <ul className="list-disc pl-5 mt-2 space-y-1 ws-small ws-muted">
                  {(previewTpl.externalSetup ?? []).map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              </section>
            )}

            <section className="ws-drawer-section" aria-label="Template steps preview">
              <h3 className="ws-small font-semibold">Workflow steps ({previewTpl.steps.length})</h3>
              <ol className="ws-template-steps-list mt-2">
                {previewTpl.steps.map((step, index) => (
                  <li key={String(step.id ?? index)} className="ws-between !gap-2">
                    <div className="min-w-0">
                      <span className="ws-small font-semibold">
                        {index + 1}. {String(step.name ?? step.id)}
                      </span>
                      <div className="ws-small ws-muted ws-break">
                        {step.type === 'action'
                          ? `${String(step.provider)} · ${String(step.toolName)}`
                          : String(step.type)}
                      </div>
                    </div>
                    <Tag>{String(step.type)}</Tag>
                  </li>
                ))}
              </ol>
            </section>

            <section className="ws-drawer-section ws-stack !gap-3" aria-label="Customize template">
              <div className="ws-row !gap-1.5">
                <Settings2 size={14} aria-hidden="true" />
                <h3 className="ws-small font-semibold">Customize before activating</h3>
              </div>

              <label className="ws-field">
                Workflow name
                <input
                  className="ws-input"
                  aria-label="Template custom name"
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                />
              </label>

              <label className="ws-field">
                Trigger type
                <select
                  className="ws-input"
                  aria-label="Template trigger type"
                  value={customTrigger}
                  onChange={(e) => setCustomTrigger(e.target.value as TriggerType)}
                >
                  {supportedTriggers.map((trig) => (
                    <option key={trig} value={trig}>
                      {triggerLabel(trig)}
                    </option>
                  ))}
                </select>
              </label>

              {activePlaceholders.map((p) => (
                <label key={p.key} className="ws-field">
                  {p.stepName} · <code>{p.field}</code>
                  <input
                    className="ws-input ws-mono"
                    aria-label={`${p.stepName} ${p.field}`}
                    type="text"
                    value={placeholderValues[p.key] ?? ''}
                    onChange={(e) =>
                      setPlaceholderValues((prev) => ({ ...prev, [p.key]: e.target.value }))
                    }
                  />
                </label>
              ))}

              <p className="ws-small ws-muted ws-row !gap-1.5">
                <ShieldAlert size={14} aria-hidden="true" />
                Write consent stays off until you explicitly authorize or approve each write.
              </p>
            </section>

            <section className="ws-drawer-section ws-stack !gap-2" aria-label="Template test results">
              <div className="ws-between !gap-2">
                <div className="ws-row !gap-1.5">
                  <FlaskConical size={14} aria-hidden="true" />
                  <h3 className="ws-small font-semibold">Dry-run test</h3>
                </div>
                <button
                  type="button"
                  className="ws-btn ws-btn-sm"
                  disabled={testing}
                  onClick={() => void runDryRunTest()}
                >
                  <Play size={12} aria-hidden="true" />
                  {testing ? 'Testing…' : 'Run dry-run test'}
                </button>
              </div>
              <p className="ws-small ws-muted">
                Runs deterministic validation against sample trigger data and fixtures without calling external providers.
              </p>
              {testError && (
                <p role="alert" className="ws-notice" data-tone="deny">
                  {testError}
                </p>
              )}
              {testOutput && (
                <div className="ws-stack !gap-2">
                  <div className="ws-row !gap-1.5 ws-small">
                    <CheckCircle2 size={14} className="text-[var(--ab-ok)]" aria-hidden="true" />
                    <strong>{testOutput.providerCalls} provider calls</strong>
                    <span className="ws-muted">({testOutput.steps.length} steps evaluated)</span>
                  </div>
                  <ol className="ws-template-steps-list">
                    {testOutput.steps.map((s) => (
                      <li key={s.id} className="ws-stack !gap-1">
                        <div className="ws-between !gap-2">
                          <span className="ws-small font-semibold">{s.name}</span>
                          <Tag tone={previewStatusTone(s.status)}>{s.status}</Tag>
                        </div>
                        {s.detail !== undefined && (
                          <pre
                            tabIndex={0}
                            aria-label={`${s.name} output preview`}
                            className="ws-code !p-2 !text-[11px] max-h-32"
                          >
                            {JSON.stringify(s.detail, null, 2)}
                          </pre>
                        )}
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </section>

            <div className="ws-row !gap-2">
              <button type="button" className="ws-btn ws-btn-pri" onClick={customizeInBuilder}>
                Customize in builder
              </button>
              <button type="button" className="ws-btn" onClick={closePreview}>
                Cancel
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
