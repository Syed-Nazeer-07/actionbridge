'use client';

import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, FlaskConical, GripVertical, Plus, Trash2 } from 'lucide-react';
import { providerName } from '@/lib/provider-directory';
import { apiFetch } from '@/lib/api';
import { variablesFor, type TriggerVariable } from '@/lib/workflow-triggers';
import type { BuilderToolInfo, NodeExecutionState } from '@/lib/workflow-builder';
import { WorkflowCanvas } from './WorkflowCanvas';
import { HttpStepFields } from './HttpStepFields';

type Step = Record<string, unknown>;

function parseSteps(value: string): Step[] | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.some((step) => !step || typeof step !== 'object' || Array.isArray(step))) return null;
    return parsed as Step[];
  } catch {
    return null;
  }
}

function makeStep(type: string, variable = 'note'): Step {
  const id = 'step_' + crypto.randomUUID().replaceAll('-', '_');
  if (type === 'action') {
    return {
      id,
      name: 'Provider action',
      type,
      provider: '',
      toolName: '',
      inputMapping: {},
      allowAutomatedWrite: false,
      requireRunApproval: false,
    };
  }
  if (type === 'http') return { id, name: 'Call an API', type, method: 'GET', url: '' };
  if (type === 'condition') {
    return {
      id,
      name: 'Check condition',
      type,
      rules: [{ path: 'trigger.' + variable, operator: 'exists' }],
      matchMode: 'all',
      onFalse: 'halt',
    };
  }
  return {
    id,
    name: 'Transform data',
    type: 'transform',
    outputTemplate: { message: '{{trigger.' + variable + '}}' },
  };
}

function makeActionStepFromTool(tool: BuilderToolInfo): Step {
  const id = 'step_' + crypto.randomUUID().replaceAll('-', '_');
  const mapping: Record<string, unknown> = {};
  const properties = tool.inputJsonSchema?.properties ?? {};
  for (const reqKey of tool.inputJsonSchema?.required ?? []) {
    const prop = properties[reqKey];
    mapping[reqKey] =
      prop?.type === 'array'
        ? []
        : prop?.type === 'boolean'
          ? false
          : prop?.type === 'number' || prop?.type === 'integer'
            ? 0
            : '';
  }
  return {
    id,
    name: tool.title,
    type: 'action',
    provider: tool.provider,
    toolName: tool.name,
    inputMapping: mapping,
    allowAutomatedWrite: false,
    requireRunApproval: tool.actionType === 'write',
  };
}

// Values a step can borrow: what the trigger sends, and what earlier steps produce.
function choicesFor(variables: TriggerVariable[], previousSteps: Step[]) {
  return [
    ...variables.map((v) => ({ value: '{{trigger.' + v.path + '}}', label: v.label })),
    ...previousSteps.flatMap((step) => {
      const name = String(step.name ?? step.id);
      const keys =
        step.type === 'transform' && step.outputTemplate && typeof step.outputTemplate === 'object'
          ? Object.keys(step.outputTemplate as Step)
          : [];
      return [
        ...keys.map((key) => ({ value: '{{steps.' + String(step.id) + '.data.' + key + '}}', label: name + ': ' + key })),
        ...(step.type === 'http' ? [{ value: '{{steps.' + String(step.id) + '.data.body}}', label: name + ': response body' }] : []),
        { value: '{{steps.' + String(step.id) + '.data}}', label: name + ': everything it returns' },
      ];
    }),
  ];
}

function MappingFields({
  mapping,
  onChange,
  tool,
  choices,
  label,
}: {
  mapping: unknown;
  onChange: (mapping: Record<string, unknown>) => void;
  tool?: BuilderToolInfo;
  choices: Array<{ value: string; label: string }>;
  label: string;
}) {
  const [newKey, setNewKey] = useState('');
  const data = mapping && typeof mapping === 'object' && !Array.isArray(mapping) ? (mapping as Record<string, unknown>) : {};
  const properties = tool?.inputJsonSchema?.properties ?? {};
  const required = tool?.inputJsonSchema?.required ?? [];
  const keys = Array.from(new Set([...Object.keys(properties), ...Object.keys(data)]));
  const validKey = (key: string) =>
    key.length > 0 &&
    key.length <= 120 &&
    !['__proto__', 'prototype', 'constructor', '_approvalId', '_idempotencyKey'].includes(key) &&
    !Object.hasOwn(data, key);
  const add = () => {
    const key = newKey.trim();
    if (validKey(key)) {
      onChange({ ...data, [key]: '' });
      setNewKey('');
    }
  };
  return (
    <div className="ws-stack !gap-3">
      <h4 className="ws-small font-semibold">{label}</h4>
      {keys.length === 0 && <p className="ws-small ws-muted">Add a field to fill in a value.</p>}
      {keys.map((key) => {
        const present = Object.hasOwn(data, key);
        const value = data[key];
        const items = properties[key]?.items;
        // Lists of plain values are edited one per line; lists of objects stay in Advanced JSON.
        const list =
          properties[key]?.type === 'array' &&
          Boolean(items) &&
          (items!.anyOf?.map((option) => option.type) ?? [items!.type]).every((type) =>
            ['string', 'number', 'integer', 'boolean'].includes(type ?? '')
          );
        const lines = list && Array.isArray(value) && value.every((item) => typeof item !== 'object') ? value.map(String) : null;
        return (
          <div key={key} className="ws-stack !gap-1">
            <div className="ws-between">
              <span className="ws-break ws-small font-semibold">
                {key}
                {required.includes(key) ? ' *' : ''}
              </span>
              {present && (
                <button
                  type="button"
                  aria-label={'Remove field ' + key}
                  onClick={() => onChange(Object.fromEntries(Object.entries(data).filter(([k]) => k !== key)))}
                  className="ws-link ws-small"
                >
                  Remove
                </button>
              )}
            </div>
            {properties[key]?.description && <p className="ws-small ws-muted">{properties[key].description}</p>}
            {!present ? (
              <div>
                <button
                  type="button"
                  onClick={() =>
                    onChange({
                      ...data,
                      [key]: list
                        ? []
                        : properties[key]?.type === 'boolean'
                          ? false
                          : properties[key]?.type === 'number' || properties[key]?.type === 'integer'
                            ? 0
                            : '',
                    })
                  }
                  className="ws-btn ws-btn-sm"
                >
                  Set {key}
                </button>
              </div>
            ) : lines ? (
              <label className="ws-field">
                One per line
                <textarea
                  aria-label={'Mapping ' + key}
                  className="ws-input"
                  rows={3}
                  value={lines.join('\n')}
                  onChange={(event) =>
                    onChange({ ...data, [key]: event.target.value === '' ? [] : event.target.value.split('\n') })
                  }
                />
              </label>
            ) : typeof value === 'string' ? (
              <input
                aria-label={'Mapping ' + key}
                className="ws-input"
                value={value}
                onChange={(event) => onChange({ ...data, [key]: event.target.value })}
              />
            ) : typeof value === 'boolean' ? (
              <label className="ws-check">
                <input
                  type="checkbox"
                  checked={value}
                  onChange={(event) => onChange({ ...data, [key]: event.target.checked })}
                />{' '}
                {key}
              </label>
            ) : typeof value === 'number' ? (
              <input
                aria-label={'Mapping ' + key}
                type="number"
                step="any"
                className="ws-input"
                value={value}
                onChange={(event) => {
                  if (event.target.value !== '' && Number.isFinite(Number(event.target.value))) {
                    onChange({ ...data, [key]: Number(event.target.value) });
                  }
                }}
              />
            ) : (
              <p className="ws-code">{JSON.stringify(value)} · edit structured values in Advanced JSON</p>
            )}
            {present && (
              <>
                <select
                  aria-label={'Bind variable to ' + key}
                  className="ws-input ws-small"
                  value=""
                  onChange={(event) => {
                    if (event.target.value) {
                      onChange({ ...data, [key]: lines ? [...lines, event.target.value] : event.target.value });
                    }
                  }}
                >
                  <option value="">Use a value from the trigger or an earlier step…</option>
                  {choices.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
                </select>
                {choices.length > 0 && (
                  <div className="ws-var-chips">
                    {choices.slice(0, 6).map((choice) => (
                      <button
                        key={choice.value + '-' + key}
                        type="button"
                        className="ws-var-chip"
                        onClick={() =>
                          onChange({
                            ...data,
                            [key]: lines
                              ? [...lines, choice.value]
                              : typeof value === 'string' && value.length > 0
                                ? `${value} ${choice.value}`
                                : choice.value,
                          })
                        }
                        title={`Insert ${choice.value}`}
                      >
                        + {choice.label}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        );
      })}
      <div className="flex gap-2">
        <input
          aria-label={label + ' new field'}
          value={newKey}
          onChange={(event) => setNewKey(event.target.value)}
          placeholder="New field name"
          className="ws-input"
        />
        <button type="button" disabled={!validKey(newKey.trim())} onClick={add} className="ws-btn ws-btn-sm shrink-0">
          Add field
        </button>
      </div>
    </div>
  );
}

function ConditionFields({ step, onChange }: { step: Step; onChange: (patch: Step) => void }) {
  const rules = Array.isArray(step.rules)
    ? step.rules.filter((r): r is Step => !!r && typeof r === 'object' && !Array.isArray(r))
    : [];
  const patchRule = (index: number, patch: Step) =>
    onChange({ rules: rules.map((r, i) => (i === index ? { ...r, ...patch } : r)) });
  return (
    <div className="ws-stack !gap-3">
      <label className="ws-field">
        Match rules
        <select
          className="ws-input"
          value={String(step.matchMode ?? 'all')}
          onChange={(e) => onChange({ matchMode: e.target.value })}
        >
          <option value="all">All rules (AND)</option>
          <option value="any">Any rule (OR)</option>
        </select>
      </label>
      {rules.map((rule, index) => (
        <div key={index} className="ws-stack !gap-2 rounded-[10px] bg-[var(--ab-surface-muted)] p-3">
          <label className="ws-field">
            Rule {index + 1} path
            <input
              className="ws-input"
              value={String(rule.path ?? '')}
              placeholder="trigger.note"
              onChange={(e) => patchRule(index, { path: e.target.value })}
            />
          </label>
          <label className="ws-field">
            Operator
            <select
              className="ws-input"
              value={String(rule.operator ?? 'exists')}
              onChange={(e) => patchRule(index, { operator: e.target.value })}
            >
              {['exists', 'equals', 'not_equals', 'contains', 'gt', 'lt'].map((op) => (
                <option key={op} value={op}>
                  {op.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
          </label>
          {rule.operator !== 'exists' && (
            <div className="ws-stack !gap-1">
              <label className="ws-field">
                Value type
                <select
                  className="ws-input"
                  value={
                    typeof rule.value === 'number'
                      ? 'number'
                      : typeof rule.value === 'boolean'
                        ? 'boolean'
                        : rule.value === null
                          ? 'null'
                          : typeof rule.value === 'object'
                            ? 'structured'
                            : 'string'
                  }
                  onChange={(e) =>
                    patchRule(index, {
                      value:
                        e.target.value === 'number'
                          ? 0
                          : e.target.value === 'boolean'
                            ? false
                            : e.target.value === 'null'
                              ? null
                              : '',
                    })
                  }
                >
                  <option value="string">Text</option>
                  <option value="number">Number</option>
                  <option value="boolean">Boolean</option>
                  <option value="null">Null</option>
                  {rule.value !== null && typeof rule.value === 'object' && (
                    <option value="structured">Structured (JSON)</option>
                  )}
                </select>
              </label>
              {typeof rule.value === 'boolean' ? (
                <label className="ws-check">
                  <input
                    type="checkbox"
                    checked={rule.value}
                    onChange={(e) => patchRule(index, { value: e.target.checked })}
                  />{' '}
                  True
                </label>
              ) : typeof rule.value === 'number' ? (
                <input
                  aria-label={'Rule ' + (index + 1) + ' value'}
                  className="ws-input"
                  type="number"
                  step="any"
                  value={rule.value}
                  onChange={(e) => {
                    if (e.target.value !== '') patchRule(index, { value: Number(e.target.value) });
                  }}
                />
              ) : rule.value === null ? null : typeof rule.value === 'object' ? (
                <p className="ws-small ws-muted">Edit structured values in Advanced JSON.</p>
              ) : (
                <input
                  aria-label={'Rule ' + (index + 1) + ' value'}
                  className="ws-input"
                  value={String(rule.value ?? '')}
                  onChange={(e) => patchRule(index, { value: e.target.value })}
                />
              )}
            </div>
          )}
          <button
            type="button"
            disabled={rules.length <= 1}
            className="ws-link ws-small self-start disabled:opacity-40"
            onClick={() => onChange({ rules: rules.filter((_, i) => i !== index) })}
          >
            Remove rule {index + 1}
          </button>
        </div>
      ))}
      <button
        type="button"
        disabled={rules.length >= 20}
        className="ws-btn ws-btn-sm self-start"
        onClick={() => onChange({ rules: [...rules, { path: 'trigger.note', operator: 'exists' }] })}
      >
        Add rule
      </button>
    </div>
  );
}

export function WorkflowStepEditor({
  value,
  onChange,
  trigger = 'You press Run',
  triggerType = 'manual',
  modeOverride,
  onModeChange,
  selectedIndexOverride,
  onSelectedIndexChange,
  executionStates,
  validationByStep,
  onTestStep,
  testingStepId,
  stepTestResults,
  onToolsLoaded,
}: {
  value: string;
  onChange: (value: string) => void;
  trigger?: string;
  triggerType?: string;
  modeOverride?: 'visual' | 'canvas' | 'json';
  onModeChange?: (mode: 'visual' | 'canvas' | 'json') => void;
  selectedIndexOverride?: number;
  onSelectedIndexChange?: (index: number) => void;
  executionStates?: Record<string, NodeExecutionState>;
  validationByStep?: Record<string, { errors: number; warnings: number }>;
  onTestStep?: (stepId: string) => void;
  testingStepId?: string | null;
  stepTestResults?: Record<string, { status: string; detail?: unknown }>;
  onToolsLoaded?: (tools: BuilderToolInfo[]) => void;
}) {
  const variables = variablesFor(triggerType);
  const [internalMode, setInternalMode] = useState<'visual' | 'canvas' | 'json'>('visual');
  const [internalSelectedIndex, setInternalSelectedIndex] = useState(0);
  const [tools, setTools] = useState<BuilderToolInfo[]>([]);
  const [catalogError, setCatalogError] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const mode = modeOverride ?? internalMode;
  const setMode = (next: 'visual' | 'canvas' | 'json') => {
    setInternalMode(next);
    onModeChange?.(next);
  };
  const selectedIndex = selectedIndexOverride ?? internalSelectedIndex;
  const setSelectedIndex = (next: number) => {
    setInternalSelectedIndex(next);
    onSelectedIndexChange?.(next);
  };

  const steps = parseSteps(value);

  useEffect(() => {
    let active = true;
    apiFetch<{ tools: BuilderToolInfo[] }>('/api/tools')
      .then((res) => {
        if (!active) return;
        const filtered = res.tools.filter(
          (tool) => tool.actionType !== 'destructive' && !tool.provider.startsWith('mcp-')
        );
        setTools(filtered);
        onToolsLoaded?.(filtered);
      })
      .catch(() => {
        if (active) setCatalogError(true);
      });
    return () => {
      active = false;
    };
  }, [onToolsLoaded]);

  const save = (next: Step[]) => onChange(JSON.stringify(next, null, 2));
  const update = (index: number, patch: Step) => {
    if (steps) save(steps.map((step, i) => (i === index ? { ...step, ...patch } : step)));
  };
  const move = (from: number, to: number) => {
    if (!steps || from === to || to < 0 || to >= steps.length) return;
    const next = [...steps];
    const [step] = next.splice(from, 1);
    if (step) {
      next.splice(to, 0, step);
      save(next);
      setSelectedIndex(to);
    }
  };
  const addAfter = (type: string, after: number) => {
    if (!steps || steps.length >= 20) return;
    const insertAt = Math.max(0, Math.min(after + 1, steps.length));
    const next = [...steps];
    next.splice(insertAt, 0, makeStep(type, variables[0]!.path));
    save(next);
    setSelectedIndex(insertAt);
  };
  const addActionBlock = (tool: BuilderToolInfo, after: number) => {
    if (!steps || steps.length >= 20) return;
    const insertAt = Math.max(0, Math.min(after + 1, steps.length));
    const next = [...steps];
    next.splice(insertAt, 0, makeActionStepFromTool(tool));
    save(next);
    setSelectedIndex(insertAt);
  };
  const remove = (index: number) => {
    if (!steps) return;
    save(steps.filter((_, i) => i !== index));
    setSelectedIndex(Math.max(0, Math.min(index, steps.length - 2)));
  };
  const activeIndex = Math.max(0, Math.min(selectedIndex, (steps?.length ?? 1) - 1));
  const issues = (steps ?? []).flatMap((step, index) => {
    const ids = new Set((steps ?? []).slice(0, index).map((s) => String(s.id)));
    const bindings = JSON.stringify(
      step.type === 'http' ? [step.url, step.body] : step.inputMapping ?? step.outputTemplate ?? {}
    );
    const refs = [...bindings.matchAll(/\{\{\s*steps\.([A-Za-z0-9_-]+)(?=\.|\[|\s*\}\})/g)].map(
      (match) => match[1]!
    );
    if (Array.isArray(step.rules)) {
      for (const rule of step.rules) {
        if (rule && typeof rule === 'object' && typeof rule.path === 'string') {
          const match = /^steps\.([A-Za-z0-9_-]+)(?=\.|\[|$)/.exec(rule.path);
          if (match) refs.push(match[1]!);
        }
      }
    }
    return [...new Set(refs.filter((id) => !ids.has(id)))].map(
      (id) => 'Step ' + (index + 1) + ' references "' + id + '" before it is available.'
    );
  });

  return (
    <section className="ws-card ws-pad ws-stack min-w-0" aria-label="Workflow step editor">
      <div className="ws-between">
        <div>
          <span className="ws-when">Then</span>
          <h3>Do these steps, in order</h3>
        </div>
        <div className="ws-seg" role="group" aria-label="Editor view">
          {(['visual', 'canvas', 'json'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              aria-pressed={mode === tab}
              onClick={() => setMode(tab)}
            >
              {tab === 'visual' ? 'Visual' : tab === 'canvas' ? 'Canvas' : 'Advanced JSON'}
            </button>
          ))}
        </div>
      </div>

      {mode === 'json' || !steps ? (
        <div className="ws-stack !gap-1">
          {!steps && (
            <p role="alert" className="ws-notice" data-tone="deny">
              Enter a valid JSON array of step objects before switching back to visual editing.
            </p>
          )}
          <label htmlFor="workflow-steps-json" className="ws-small font-semibold">
            Steps definition
          </label>
          <textarea
            id="workflow-steps-json"
            rows={14}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            className="ws-input ws-mono"
          />
          <p className="ws-small ws-muted">
            Edit input mappings, transforms, condition rules and step IDs here. Changes are shared with the visual editor.
          </p>
        </div>
      ) : (
        <>
          {issues.length > 0 && (
            <div role="alert" className="ws-notice" data-tone="wait">
              <p className="font-semibold">Review step references</p>
              {issues.map((issue) => (
                <p key={issue}>{issue}</p>
              ))}
            </div>
          )}
          <div className={mode === 'canvas' ? 'ws-studio-layout' : 'ws-stack'}>
            {mode === 'canvas' && (
              <WorkflowCanvas
                steps={steps}
                trigger={trigger}
                selectedIndex={activeIndex}
                onSelect={setSelectedIndex}
                onMove={move}
                onRemove={remove}
                onAdd={addAfter}
                onAddActionBlock={addActionBlock}
                tools={tools}
                executionStates={executionStates}
                validationByStep={validationByStep}
                onTestStep={onTestStep}
                testingStepId={testingStepId}
              />
            )}
            <div className={(mode === 'canvas' ? 'ws-studio-inspector ' : '') + 'ws-stack min-w-0'}>
              {mode === 'canvas' && (
                <div className="ws-studio-inspector-head">
                  <div>
                    <h4 className="font-semibold">Step inspector</h4>
                    <p className="ws-small ws-muted">
                      {steps.length
                        ? 'Configure step ' + (activeIndex + 1) + ' of ' + steps.length
                        : 'Add a step to begin.'}
                    </p>
                  </div>
                  <span className="ws-small ws-muted">Edits sync with JSON</span>
                </div>
              )}
              {steps.map((step, index) => {
                if (mode === 'canvas' && index !== activeIndex) return null;
                const stepId = String(step.id ?? index);
                const selected = tools.find((tool) => tool.name === step.toolName);
                const action = step.type === 'action';
                const provider =
                  selected?.provider ?? (typeof step.provider === 'string' ? step.provider : '');
                const providers = Array.from(new Set(tools.map((tool) => tool.provider))).sort(
                  (x, y) =>
                    Number(tools.some((t) => t.provider === y && t.connected)) -
                      Number(tools.some((t) => t.provider === x && t.connected)) || x.localeCompare(y)
                );
                const choices = choicesFor(variables, steps.slice(0, index));
                const stepTest = stepTestResults?.[stepId];
                const isTestingThis = testingStepId === stepId;

                return (
                  <article
                    key={stepId + '-' + index}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (dragIndex !== null) move(dragIndex, index);
                      setDragIndex(null);
                    }}
                    className="ws-stack !gap-3 rounded-[12px] border border-[var(--ab-border)] p-3.5"
                  >
                    <div className="ws-between">
                      <div className="flex items-center gap-2">
                        <span
                          draggable
                          onDragStart={(event) => {
                            setDragIndex(index);
                            event.dataTransfer.effectAllowed = 'move';
                            event.dataTransfer.setData('text/plain', String(index));
                          }}
                          onDragEnd={() => setDragIndex(null)}
                          className="ws-muted cursor-grab"
                          title="Drag to reorder"
                        >
                          <GripVertical size={17} aria-hidden="true" />
                        </span>
                        <strong className="ws-small">
                          {index + 1}.{' '}
                          {action
                            ? 'Do something in an app'
                            : step.type === 'http'
                              ? 'Call an API'
                              : step.type === 'condition'
                                ? 'Only continue if'
                                : 'Reshape data'}
                        </strong>
                      </div>
                      <div className="flex gap-1">
                        {onTestStep && (
                          <button
                            type="button"
                            aria-label={'Test step ' + (index + 1)}
                            disabled={Boolean(testingStepId)}
                            className="ws-btn ws-btn-sm"
                            onClick={() => onTestStep(stepId)}
                          >
                            <FlaskConical size={13} aria-hidden="true" />
                            {isTestingThis ? 'Testing…' : 'Test step'}
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={'Move step ' + (index + 1) + ' up'}
                          disabled={index === 0}
                          className="ws-btn ws-btn-sm"
                          onClick={() => move(index, index - 1)}
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          type="button"
                          aria-label={'Move step ' + (index + 1) + ' down'}
                          disabled={index === steps.length - 1}
                          className="ws-btn ws-btn-sm"
                          onClick={() => move(index, index + 1)}
                        >
                          <ArrowDown size={14} />
                        </button>
                        <button
                          type="button"
                          aria-label={'Remove step ' + (index + 1)}
                          className="ws-btn ws-btn-sm"
                          onClick={() => remove(index)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    <label className="ws-field">
                      Step name
                      <input
                        className="ws-input"
                        aria-label={'Step ' + (index + 1) + ' name'}
                        value={String(step.name ?? '')}
                        onChange={(event) => update(index, { name: event.target.value })}
                      />
                    </label>

                    {action && (
                      <>
                        <div className="ws-two !gap-3">
                          <label className="ws-field">
                            App
                            <select
                              aria-label={'Step ' + (index + 1) + ' app'}
                              className="ws-input"
                              value={provider}
                              onChange={(event) =>
                                update(index, {
                                  provider: event.target.value,
                                  toolName: '',
                                  inputMapping: {},
                                  allowAutomatedWrite: false,
                                  requireRunApproval: false,
                                })
                              }
                            >
                              <option value="">Select an app</option>
                              {provider && !providers.includes(provider) && (
                                <option value={provider}>{providerName(provider)}</option>
                              )}
                              {providers.map((id) => (
                                <option key={id} value={id}>
                                  {providerName(id)}
                                  {tools.some((t) => t.provider === id && t.connected) ? '' : ' (not connected)'}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="ws-field">
                            Action
                            <select
                              aria-label={'Step ' + (index + 1) + ' tool'}
                              className="ws-input"
                              value={String(step.toolName ?? '')}
                              onChange={(event) => {
                                const tool = tools.find((item) => item.name === event.target.value);
                                update(index, {
                                  toolName: tool?.name ?? '',
                                  provider: tool?.provider ?? provider,
                                  inputMapping: {},
                                  allowAutomatedWrite: false,
                                  requireRunApproval: tool?.actionType === 'write',
                                });
                              }}
                            >
                              <option value="">Select an action</option>
                              {!selected && typeof step.toolName === 'string' && step.toolName && (
                                <option value={step.toolName}>{step.toolName} (unavailable)</option>
                              )}
                              {tools
                                .filter((tool) => !provider || tool.provider === provider)
                                .map((tool) => (
                                  <option key={tool.name} value={tool.name}>
                                    {tool.title} ({tool.actionType === 'read' ? 'reads' : 'writes'})
                                  </option>
                                ))}
                            </select>
                          </label>
                        </div>
                        {catalogError && (
                          <p className="ws-notice" data-tone="deny">
                            Tool catalog unavailable. Advanced JSON remains available.
                          </p>
                        )}
                        {selected && (!selected.connected || !selected.scopesSatisfied) && (
                          <p className="ws-notice" data-tone="wait">
                            Connect {providerName(selected.provider)} and grant the required access before running this step.{' '}
                            <a className="ws-link" href={'/integrations?app=' + selected.provider}>
                              Open Apps
                            </a>
                          </p>
                        )}
                        {selected?.actionType === 'write' && (
                          <div className="ws-notice ws-stack !gap-2" data-tone="wait">
                            <label className="ws-field">
                              This step writes to {providerName(selected.provider)}
                              <select
                                aria-label={'Step ' + (index + 1) + ' write authorization'}
                                className="ws-input"
                                value={
                                  step.requireRunApproval === true
                                    ? 'each_run'
                                    : step.allowAutomatedWrite === true
                                      ? 'automatic'
                                      : 'not_authorized'
                                }
                                onChange={(event) =>
                                  update(index, {
                                    requireRunApproval: event.target.value === 'each_run',
                                    allowAutomatedWrite: event.target.value === 'automatic',
                                  })
                                }
                              >
                                <option value="not_authorized">Choose authorization</option>
                                <option value="each_run">Ask me on each run</option>
                                <option value="automatic">Write without asking</option>
                              </select>
                            </label>
                            <p className="ws-small">
                              {step.requireRunApproval === true
                                ? 'The run pauses before this write until you review and approve its resolved inputs.'
                                : step.allowAutomatedWrite === true
                                  ? 'This write may modify external resources on future runs without per-run confirmation. Review its destination and mapping.'
                                  : 'A write requires an explicit authorization mode before saving.'}
                            </p>
                          </div>
                        )}
                      </>
                    )}

                    {action && (
                      <MappingFields
                        key={stepId}
                        label="Input mapping"
                        mapping={step.inputMapping}
                        tool={selected}
                        choices={choices}
                        onChange={(inputMapping) =>
                          update(index, { inputMapping, allowAutomatedWrite: false })
                        }
                      />
                    )}
                    {step.type === 'http' && (
                      <HttpStepFields
                        key={stepId}
                        step={step}
                        index={index}
                        choices={choices}
                        onChange={(patch) => update(index, patch)}
                      />
                    )}
                    {step.type === 'transform' && (
                      <MappingFields
                        key={stepId}
                        label="Output mapping"
                        mapping={step.outputTemplate}
                        choices={choices}
                        onChange={(outputTemplate) => update(index, { outputTemplate })}
                      />
                    )}
                    {step.type === 'condition' && (
                      <ConditionFields step={step} onChange={(patch) => update(index, patch)} />
                    )}
                    {step.type === 'condition' && (
                      <label className="ws-field">
                        If the condition is false
                        <select
                          className="ws-input"
                          value={String(step.onFalse ?? 'halt')}
                          onChange={(event) => update(index, { onFalse: event.target.value })}
                        >
                          <option value="halt">Stop workflow</option>
                          <option value="skip_next">Skip next step</option>
                        </select>
                      </label>
                    )}

                    {stepTest && (
                      <div
                        className="ws-notice ws-stack !gap-1"
                        data-tone={
                          stepTest.status === 'invalid_action_input' || stepTest.status === 'not_reached'
                            ? 'deny'
                            : stepTest.status === 'action_not_executed' || stepTest.status === 'condition_false'
                              ? 'wait'
                              : 'ok'
                        }
                        aria-live="polite"
                      >
                        <strong className="ws-small">
                          Step test: {stepTest.status.replaceAll('_', ' ')} (no external calls)
                        </strong>
                        {stepTest.detail !== undefined && (
                          <pre className="ws-code">{JSON.stringify(stepTest.detail, null, 2)}</pre>
                        )}
                      </div>
                    )}

                    <div className="ws-between">
                      <code className="ws-break ws-small ws-muted">
                        ID: {String(step.id ?? 'missing')} · {`{{steps.${stepId}.data}}`}
                      </code>
                      <button
                        type="button"
                        className="ws-link ws-small"
                        onClick={() => setMode('json')}
                      >
                        Edit{' '}
                        {action
                          ? 'input mapping'
                          : step.type === 'http'
                            ? 'request'
                            : step.type === 'condition'
                              ? 'condition rules'
                              : 'output mapping'}
                      </button>
                    </div>
                  </article>
                );
              })}

              <div className="ws-row">
                {['action', 'http', 'condition', 'transform'].map((type) => (
                  <button
                    type="button"
                    key={type}
                    disabled={steps.length >= 20}
                    onClick={() => addAfter(type, steps.length - 1)}
                    className="ws-btn ws-btn-sm"
                  >
                    <Plus size={14} aria-hidden="true" />
                    Add {type === 'http' ? 'API call' : type}
                  </button>
                ))}
              </div>
              <p className="ws-small ws-muted">
                Reordering can affect references and conditions. Review mappings before saving. Maximum 20 steps.
              </p>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
