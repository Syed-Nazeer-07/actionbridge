'use client';

import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Blocks,
  Braces,
  ChevronLeft,
  ChevronRight,
  CircleStop,
  FlaskConical,
  GitBranch,
  Globe,
  List,
  Maximize2,
  Play,
  Plug,
  Plus,
  RotateCcw,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ProviderIcon } from '@/components/ProviderIcon';
import { providerName } from '@/lib/provider-directory';
import type { BuilderToolInfo, NodeExecutionState } from '@/lib/workflow-builder';

type Step = Record<string, unknown>;

const typeLabel = (step: Step) =>
  step.type === 'action'
    ? 'Provider action'
    : step.type === 'condition'
      ? 'Condition'
      : step.type === 'transform'
        ? 'Transform'
        : step.type === 'http'
          ? 'API call'
          : String(step.type ?? 'Step');

const fieldCount = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).length : 0;

function summary(step: Step) {
  if (step.type === 'action') return String(step.toolName || 'Choose provider tool');
  if (step.type === 'http') return String(step.method ?? 'GET') + ' ' + String(step.url || 'Choose a URL');
  if (step.type === 'condition') {
    return (
      (Array.isArray(step.rules) ? step.rules.length : 0) +
      ' rule(s) · ' +
      (step.matchMode === 'any' ? 'OR' : 'AND')
    );
  }
  if (step.type === 'transform') return fieldCount(step.outputTemplate) + ' output field(s)';
  return 'Review in Advanced JSON';
}

function falsePath(step: Step, index: number, length: number) {
  if (step.onFalse !== 'skip_next') return 'Stop workflow';
  if (index + 2 < length) return 'Skip node ' + (index + 2) + ', resume at node ' + (index + 3);
  return index + 1 < length ? 'Skip next node and finish' : 'Finish workflow';
}

function writePolicyBadge(step: Step): string | null {
  if (step.type === 'action') {
    if (step.requireRunApproval === true) return 'Approval required';
    if (step.allowAutomatedWrite === true) return 'Automated write';
  }
  if (step.type === 'http' && step.method && step.method !== 'GET') {
    if (step.requireRunApproval === true) return 'Approval required';
    if (step.allowAutomatedWrite === true) return 'Automated write';
  }
  return null;
}

export function WorkflowCanvas({
  steps,
  trigger,
  selectedIndex,
  onSelect,
  onMove,
  onRemove,
  onAdd,
  onAddActionBlock,
  tools = [],
  executionStates,
  validationByStep,
  onTestStep,
  testingStepId,
}: {
  steps: Step[];
  trigger: string;
  selectedIndex: number;
  onSelect: (index: number) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
  onAdd: (type: string, after: number) => void;
  onAddActionBlock?: (tool: BuilderToolInfo, after: number) => void;
  tools?: BuilderToolInfo[];
  executionStates?: Record<string, NodeExecutionState>;
  validationByStep?: Record<string, { errors: number; warnings: number }>;
  onTestStep?: (stepId: string) => void;
  testingStepId?: string | null;
}) {
  const [compact, setCompact] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(true);
  const [blockQuery, setBlockQuery] = useState('');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const [dragPayload, setDragPayload] = useState<string | null>(null);
  const [dropAfter, setDropAfter] = useState<number | null>(null);
  const panOrigin = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const selectedNode = useRef<HTMLDivElement>(null);
  const selectedId = steps[selectedIndex]?.id;

  useEffect(() => {
    const port = viewport.current;
    const node = selectedNode.current;
    if (!port || !node) return;
    const bounds = port.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
      port.scrollTop += rect.top - bounds.top - 12;
    }
  }, [selectedIndex, selectedId, compact]);

  const providerGroups = useMemo(() => {
    const normalized = blockQuery.trim().toLowerCase();
    const byProvider = new Map<string, { provider: string; connected: boolean; tools: BuilderToolInfo[] }>();
    for (const tool of tools) {
      const pName = providerName(tool.provider).toLowerCase();
      if (
        normalized &&
        !tool.title.toLowerCase().includes(normalized) &&
        !tool.name.toLowerCase().includes(normalized) &&
        !tool.provider.toLowerCase().includes(normalized) &&
        !pName.includes(normalized)
      ) {
        continue;
      }
      let group = byProvider.get(tool.provider);
      if (!group) {
        group = { provider: tool.provider, connected: tool.connected, tools: [] };
        byProvider.set(tool.provider, group);
      }
      if (tool.connected) group.connected = true;
      group.tools.push(tool);
    }
    return Array.from(byProvider.values()).sort(
      (a, b) => Number(b.connected) - Number(a.connected) || a.provider.localeCompare(b.provider)
    );
  }, [tools, blockQuery]);

  const clampZoom = (next: number) => Math.max(0.6, Math.min(1.4, Math.round(next * 100) / 100));

  const handleDropAt = (afterIndex: number, rawData?: string) => {
    const raw = rawData ?? dragPayload;
    setDragPayload(null);
    setDropAfter(null);
    if (!raw) return;
    try {
      const payload = JSON.parse(raw) as {
        kind: 'node' | 'logic' | 'action';
        index?: number;
        type?: string;
        toolName?: string;
      };
      if (payload.kind === 'node' && typeof payload.index === 'number') {
        const from = payload.index;
        let to = afterIndex + 1;
        if (from < to) to -= 1;
        if (from !== to && to >= 0 && to < steps.length) {
          onMove(from, to);
        }
        return;
      }
      if (payload.kind === 'logic' && payload.type) {
        onAdd(payload.type, afterIndex);
        return;
      }
      if (payload.kind === 'action' && payload.toolName) {
        const tool = tools.find((t) => t.name === payload.toolName);
        if (tool && onAddActionBlock) onAddActionBlock(tool, afterIndex);
        else onAdd('action', afterIndex);
      }
    } catch {
      /* ignore malformed drop payload */
    }
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const fitView = () => {
    setPan({ x: 0, y: 0 });
    setZoom(steps.length > 5 ? 0.85 : 1);
  };

  const transformStyle =
    zoom === 1 && pan.x === 0 && pan.y === 0
      ? undefined
      : {
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: 'top center',
        };

  return (
    <section
      aria-label="Workflow canvas"
      className="ws-studio-canvas min-w-0 overflow-hidden rounded-xl border border-[var(--ab-border)]"
    >
      <header className="ws-studio-toolbar">
        <div>
          <h4 className="text-sm font-semibold">Execution canvas</h4>
          <p className="mt-1 text-xs text-[var(--ab-muted-text)]">
            Sequential flow · {steps.length} of 20 steps
          </p>
        </div>
        <div className="ws-studio-zoombar" role="group" aria-label="Canvas controls">
          <button
            type="button"
            aria-label="Zoom out"
            className="ab-secondary-button"
            disabled={zoom <= 0.6}
            onClick={() => setZoom((z) => clampZoom(z - 0.15))}
          >
            <ZoomOut size={15} />
          </button>
          <span className="ws-studio-zoom-readout" aria-live="polite">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            className="ab-secondary-button"
            disabled={zoom >= 1.4}
            onClick={() => setZoom((z) => clampZoom(z + 0.15))}
          >
            <ZoomIn size={15} />
          </button>
          <button
            type="button"
            aria-label="Fit canvas"
            className="ab-secondary-button"
            onClick={fitView}
            title="Fit view"
          >
            <Maximize2 size={14} />
          </button>
          <button
            type="button"
            aria-label="Reset canvas view"
            className="ab-secondary-button"
            disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
            onClick={resetView}
            title="Reset zoom and pan"
          >
            <RotateCcw size={14} />
          </button>
          <button
            type="button"
            aria-pressed={paletteOpen}
            onClick={() => setPaletteOpen((value) => !value)}
            className="ab-secondary-button"
          >
            <Blocks size={15} /> Blocks
          </button>
          <button
            type="button"
            aria-pressed={compact}
            onClick={() => setCompact((value) => !value)}
            className="ab-secondary-button"
          >
            <List size={15} /> Compact
          </button>
        </div>

        <div className="ws-studio-navigation">
          <button
            type="button"
            aria-label="Previous node"
            className="ab-secondary-button"
            disabled={selectedIndex <= 0 || !steps.length}
            onClick={() => onSelect(selectedIndex - 1)}
          >
            <ChevronLeft size={16} />
          </button>
          <select
            aria-label="Jump to node"
            disabled={!steps.length}
            value={steps.length ? selectedIndex : ''}
            onChange={(event) => onSelect(Number(event.target.value))}
            className="min-w-0 flex-1 rounded-md border border-[var(--ab-border)] bg-[var(--ab-surface)] p-2 text-xs"
          >
            {!steps.length && <option value="">No steps</option>}
            {steps.map((step, index) => (
              <option key={index} value={index}>
                {index + 1}. {String(step.name || 'Untitled step')}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-label="Next node"
            className="ab-secondary-button"
            disabled={selectedIndex >= steps.length - 1}
            onClick={() => onSelect(selectedIndex + 1)}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      </header>

      <div className={paletteOpen ? 'ws-studio-shell' : 'ws-studio-shell ws-studio-shell-single'}>
        {paletteOpen && (
          <aside aria-label="Block palette" className="ws-studio-palette">
            <div className="ws-studio-palette-head">
              <strong className="ws-small">Blocks</strong>
              <span className="ws-small ws-muted">Drag or click</span>
            </div>
            <input
              type="search"
              aria-label="Filter workflow blocks"
              className="ws-input ws-small"
              placeholder="Search app or block…"
              value={blockQuery}
              onChange={(event) => setBlockQuery(event.target.value)}
            />
            <div className="ws-studio-palette-scroll">
              <p className="ws-studio-kicker">Logic & flow</p>
              <div className="ws-studio-palette-list">
                {[
                  { type: 'transform', label: 'Transform block', icon: Braces },
                  { type: 'condition', label: 'Condition block', icon: GitBranch },
                  { type: 'http', label: 'API call block', icon: Globe },
                  { type: 'action', label: 'Custom app action', icon: Plug },
                ].map((block) => {
                  const Icon = block.icon;
                  const payload = JSON.stringify({ kind: 'logic', type: block.type });
                  return (
                    <button
                      key={block.type}
                      type="button"
                      draggable={steps.length < 20}
                      disabled={steps.length >= 20}
                      onDragStart={(event) => {
                        setDragPayload(payload);
                        event.dataTransfer.effectAllowed = 'copy';
                        event.dataTransfer.setData('application/x-actionbridge-block', payload);
                      }}
                      onDragEnd={() => {
                        setDragPayload(null);
                        setDropAfter(null);
                      }}
                      onClick={() => onAdd(block.type, selectedIndex)}
                      className="ws-studio-block-item"
                    >
                      <Icon size={14} aria-hidden="true" />
                      <span>{block.label}</span>
                    </button>
                  );
                })}
              </div>

              <p className="ws-studio-kicker mt-3">App actions</p>
              {providerGroups.length === 0 ? (
                <p className="ws-small ws-muted">No matching app blocks.</p>
              ) : (
                <div className="ws-stack !gap-2">
                  {providerGroups.slice(0, blockQuery.trim() ? 17 : 8).map((group) => (
                    <div key={group.provider} className="ws-studio-palette-group">
                      <div className="ws-studio-palette-provider">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <ProviderIcon provider={group.provider} className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate font-semibold">{providerName(group.provider)}</span>
                        </span>
                        <span
                          className="ws-studio-conn-dot"
                          data-connected={group.connected}
                          title={group.connected ? 'Connected' : 'Not connected'}
                          aria-hidden="true"
                        />
                      </div>
                      <div className="ws-studio-palette-list">
                        {group.tools.slice(0, blockQuery.trim() ? 8 : 3).map((tool) => {
                          const payload = JSON.stringify({ kind: 'action', toolName: tool.name });
                          return (
                            <button
                              key={tool.name}
                              type="button"
                              draggable={steps.length < 20}
                              disabled={steps.length >= 20}
                              onDragStart={(event) => {
                                setDragPayload(payload);
                                event.dataTransfer.effectAllowed = 'copy';
                                event.dataTransfer.setData(
                                  'application/x-actionbridge-block',
                                  payload
                                );
                              }}
                              onDragEnd={() => {
                                setDragPayload(null);
                                setDropAfter(null);
                              }}
                              onClick={() => {
                                if (onAddActionBlock) onAddActionBlock(tool, selectedIndex);
                                else onAdd('action', selectedIndex);
                              }}
                              className="ws-studio-block-item"
                            >
                              <span className="truncate flex-1">{tool.title}</span>
                              <span className="ws-studio-pill">
                                {tool.actionType === 'read' ? 'read' : 'write'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}

        <div className="min-w-0 flex flex-col">
          <div
            ref={viewport}
            className="ws-studio-viewport ws-builder-canvas"
            data-compact={compact}
            data-panning={panning}
            onPointerDown={(event) => {
              const target = event.target as HTMLElement;
              if (
                event.button !== 0 ||
                target.closest('button, select, input, textarea, a, [draggable="true"]')
              ) {
                return;
              }
              setPanning(true);
              panOrigin.current = {
                startX: event.clientX,
                startY: event.clientY,
                origX: pan.x,
                origY: pan.y,
              };
            }}
            onPointerMove={(event) => {
              if (!panOrigin.current) return;
              const dx = event.clientX - panOrigin.current.startX;
              const dy = event.clientY - panOrigin.current.startY;
              setPan({
                x: Math.max(-220, Math.min(220, panOrigin.current.origX + dx)),
                y: Math.max(-220, Math.min(220, panOrigin.current.origY + dy)),
              });
            }}
            onPointerUp={() => {
              panOrigin.current = null;
              setPanning(false);
            }}
            onPointerLeave={() => {
              panOrigin.current = null;
              setPanning(false);
            }}
            onWheel={(event) => {
              if (!event.ctrlKey && !event.metaKey) return;
              event.preventDefault();
              setZoom((z) => clampZoom(z + (event.deltaY < 0 ? 0.1 : -0.1)));
            }}
          >
            <div className="ws-studio-track" style={transformStyle}>
              <div className="ws-studio-trigger">
                <span className="ws-studio-node-icon">
                  <Play size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <span className="ws-studio-kicker">Start · Trigger</span>
                  <p className="break-words text-sm font-semibold">{trigger}</p>
                </div>
              </div>

              {dragPayload && (
                <div
                  className="ws-studio-dropzone"
                  data-active={dropAfter === -1}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDropAfter(-1);
                  }}
                  onDragLeave={() => setDropAfter((cur) => (cur === -1 ? null : cur))}
                  onDrop={(event) => {
                    event.preventDefault();
                    const data =
                      event.dataTransfer.getData('application/x-actionbridge-block') ||
                      event.dataTransfer.getData('application/x-actionbridge-node');
                    handleDropAt(-1, data || undefined);
                  }}
                >
                  Drop block here
                </div>
              )}

              {steps.map((step, index) => {
                const stepId = String(step.id ?? index);
                const Icon =
                  step.type === 'action'
                    ? Plug
                    : step.type === 'http'
                      ? Globe
                      : step.type === 'condition'
                        ? GitBranch
                        : Braces;
                const current = selectedIndex === index;
                const providerId = typeof step.provider === 'string' ? step.provider : '';
                const exec = executionStates?.[stepId];
                const stepIssues = validationByStep?.[stepId];
                const policyBadge = writePolicyBadge(step);
                const nodeDragPayload = JSON.stringify({ kind: 'node', index });

                return (
                  <div
                    key={stepId + ':' + index}
                    ref={current ? selectedNode : undefined}
                    className="ws-studio-segment"
                  >
                    <div className="ws-studio-edge">
                      <span />
                      <small>{steps[index - 1]?.type === 'condition' ? 'True · continue' : 'Next'}</small>
                      <ArrowDown size={14} />
                    </div>

                    <div
                      className="ws-studio-node"
                      data-selected={current}
                      data-type={String(step.type)}
                      data-exec={exec?.tone ?? undefined}
                      draggable
                      onDragStart={(event) => {
                        setDragPayload(nodeDragPayload);
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('application/x-actionbridge-node', nodeDragPayload);
                      }}
                      onDragEnd={() => {
                        setDragPayload(null);
                        setDropAfter(null);
                      }}
                    >
                      <button
                        type="button"
                        aria-pressed={current}
                        onClick={() => onSelect(index)}
                        className="ws-studio-node-main"
                      >
                        <span className="sr-only">Select node {index + 1}: </span>
                        <span className="ws-studio-node-icon">
                          {step.type === 'action' && providerId ? (
                            <ProviderIcon provider={providerId} className="h-5 w-5" />
                          ) : (
                            <Icon size={18} />
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="ws-studio-kicker">
                            {String(index + 1).padStart(2, '0')} · {typeLabel(step)}
                            {step.type === 'action' && providerId
                              ? ` · ${providerName(providerId)}`
                              : ''}
                          </span>
                          <strong className="block break-words text-sm">
                            {String(step.name || 'Untitled step')}
                          </strong>
                          {!compact && <small className="ws-studio-summary">{summary(step)}</small>}
                          {(exec || policyBadge || (stepIssues && (stepIssues.errors > 0 || stepIssues.warnings > 0))) && (
                            <span className="ws-studio-badges">
                              {policyBadge && <span className="ws-studio-pill">{policyBadge}</span>}
                              {exec && (
                                <span
                                  className="ws-tag"
                                  data-tone={exec.tone === 'neutral' ? undefined : exec.tone}
                                >
                                  {exec.label}
                                  {exec.durationMs != null ? ` · ${exec.durationMs}ms` : ''}
                                </span>
                              )}
                              {stepIssues && stepIssues.errors > 0 && (
                                <span className="ws-tag" data-tone="deny">
                                  <AlertTriangle size={11} aria-hidden="true" /> {stepIssues.errors} issue
                                  {stepIssues.errors === 1 ? '' : 's'}
                                </span>
                              )}
                              {stepIssues && stepIssues.errors === 0 && stepIssues.warnings > 0 && (
                                <span className="ws-tag" data-tone="wait">
                                  {stepIssues.warnings} check{stepIssues.warnings === 1 ? '' : 's'}
                                </span>
                              )}
                            </span>
                          )}
                        </span>
                        {current && <span className="ws-studio-selection" aria-hidden="true" />}
                      </button>

                      {current && (
                        <div className="ws-studio-node-actions">
                          <span>Selected</span>
                          {onTestStep && (
                            <button
                              type="button"
                              aria-label={'Test node ' + (index + 1)}
                              disabled={testingStepId !== null && testingStepId !== undefined}
                              onClick={() => onTestStep(stepId)}
                              className="ab-icon-button"
                              title="Test up to this step (dry-run)"
                            >
                              <FlaskConical size={14} />
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label={'Move node ' + (index + 1) + ' up'}
                            disabled={index === 0}
                            onClick={() => onMove(index, index - 1)}
                            className="ab-icon-button disabled:opacity-30"
                          >
                            <ArrowUp size={15} />
                          </button>
                          <button
                            type="button"
                            aria-label={'Move node ' + (index + 1) + ' down'}
                            disabled={index === steps.length - 1}
                            onClick={() => onMove(index, index + 1)}
                            className="ab-icon-button disabled:opacity-30"
                          >
                            <ArrowDown size={15} />
                          </button>
                          <button
                            type="button"
                            aria-label={'Remove node ' + (index + 1)}
                            onClick={() => onRemove(index)}
                            className="ab-icon-button text-rose-600"
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      )}
                    </div>

                    {step.type === 'condition' && (
                      <div className="ws-studio-branch-grid">
                        <div className="ws-studio-branch ws-studio-branch-true">
                          <GitBranch size={14} aria-hidden="true" />
                          <span>
                            <strong>True · </strong>Continue to next step
                          </span>
                        </div>
                        <div className="ws-studio-branch">
                          <GitBranch size={14} aria-hidden="true" />
                          <span>
                            <strong>False · </strong>
                            {falsePath(step, index, steps.length)}
                          </span>
                        </div>
                      </div>
                    )}

                    {dragPayload && (
                      <div
                        className="ws-studio-dropzone"
                        data-active={dropAfter === index}
                        onDragOver={(event) => {
                          event.preventDefault();
                          setDropAfter(index);
                        }}
                        onDragLeave={() => setDropAfter((cur) => (cur === index ? null : cur))}
                        onDrop={(event) => {
                          event.preventDefault();
                          const data =
                            event.dataTransfer.getData('application/x-actionbridge-block') ||
                            event.dataTransfer.getData('application/x-actionbridge-node');
                          handleDropAt(index, data || undefined);
                        }}
                      >
                        Drop block after step {index + 1}
                      </div>
                    )}

                    {current && steps.length < 20 && (
                      <div className="ws-studio-insert">
                        <Plus size={14} />
                        <span>Insert after</span>
                        {['transform', 'condition', 'action', 'http'].map((type) => (
                          <button
                            key={type}
                            type="button"
                            onClick={() => onAdd(type, index)}
                            className="rounded-md border border-[var(--ab-border)] bg-[var(--ab-surface)] px-2 py-1 capitalize"
                          >
                            {type === 'http' ? 'API call' : type}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {steps.length === 0 && (
                <button
                  type="button"
                  onClick={() => onAdd('transform', -1)}
                  className="ab-secondary-button mt-4 w-full"
                >
                  Add first step
                </button>
              )}

              <div className="ws-studio-edge">
                <span />
                <ArrowDown size={14} />
              </div>
              <div className="ws-studio-end">
                <CircleStop size={15} /> End of workflow
              </div>
            </div>
          </div>

          <div className="ws-studio-minimap" role="group" aria-label="Workflow step minimap">
            <span className="ws-small ws-muted">Overview</span>
            <div className="ws-studio-minimap-nodes">
              <span className="ws-studio-minimap-dot" data-kind="trigger" title="Trigger" />
              {steps.map((step, index) => {
                const sId = String(step.id ?? index);
                const exec = executionStates?.[sId];
                const current = selectedIndex === index;
                return (
                  <button
                    key={sId + '-mm-' + index}
                    type="button"
                    aria-label={`Focus node ${index + 1} (${String(step.name || 'Step')})`}
                    aria-current={current ? 'step' : undefined}
                    data-active={current}
                    data-tone={exec?.tone ?? 'neutral'}
                    onClick={() => onSelect(index)}
                    className="ws-studio-minimap-step"
                  >
                    {index + 1}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
