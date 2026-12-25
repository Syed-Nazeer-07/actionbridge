'use client';

import { ArrowDown, ArrowUp, Braces, ChevronLeft, ChevronRight, CircleStop, GitBranch, Globe, List, Play, Plug, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
type Step = Record<string, unknown>;

const typeLabel = (step: Step) => step.type === 'action' ? 'Provider action' : step.type === 'condition' ? 'Condition' : step.type === 'transform' ? 'Transform' : step.type === 'http' ? 'API call' : String(step.type ?? 'Step');
const fieldCount = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).length : 0;
function summary(step: Step) {
  if (step.type === 'action') return String(step.toolName || 'Choose provider tool');
  if (step.type === 'http') return String(step.method ?? 'GET') + ' ' + String(step.url || 'Choose a URL');
  if (step.type === 'condition') return (Array.isArray(step.rules) ? step.rules.length : 0) + ' rule(s) · ' + (step.matchMode === 'any' ? 'OR' : 'AND');
  if (step.type === 'transform') return fieldCount(step.outputTemplate) + ' output field(s)';
  return 'Review in Advanced JSON';
}
function falsePath(step: Step, index: number, length: number) {
  if (step.onFalse !== 'skip_next') return 'Stop workflow';
  if (index + 2 < length) return 'Skip node ' + (index + 2) + ', resume at node ' + (index + 3);
  return index + 1 < length ? 'Skip next node and finish' : 'Finish workflow';
}

export function WorkflowCanvas({ steps, trigger, selectedIndex, onSelect, onMove, onRemove, onAdd }: {
  steps: Step[]; trigger: string; selectedIndex: number;
  onSelect: (index: number) => void; onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void; onAdd: (type: string, after: number) => void;
}) {
  const [compact, setCompact] = useState(false);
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

  return (
    <section aria-label="Workflow canvas" className="ws-studio-canvas min-w-0 overflow-hidden rounded-xl border border-[var(--ab-border)]">
      <header className="ws-studio-toolbar">
        <div><h4 className="text-sm font-semibold">Execution canvas</h4><p className="mt-1 text-xs text-[var(--ab-muted-text)]">Sequential flow · {steps.length} of 20 steps</p></div>
        <button type="button" aria-pressed={compact} onClick={() => setCompact(value => !value)} className="ab-secondary-button"><List size={15}/> Compact</button>
        <div className="ws-studio-navigation">
          <button type="button" aria-label="Previous node" className="ab-secondary-button" disabled={selectedIndex <= 0 || !steps.length} onClick={() => onSelect(selectedIndex - 1)}><ChevronLeft size={16}/></button>
          <select aria-label="Jump to node" disabled={!steps.length} value={steps.length ? selectedIndex : ''} onChange={event => onSelect(Number(event.target.value))} className="min-w-0 flex-1 rounded-md border border-[var(--ab-border)] bg-[var(--ab-surface)] p-2 text-xs">
            {!steps.length && <option value="">No steps</option>}
            {steps.map((step,index) => <option key={index} value={index}>{index + 1}. {String(step.name || 'Untitled step')}</option>)}
          </select>
          <button type="button" aria-label="Next node" className="ab-secondary-button" disabled={selectedIndex >= steps.length - 1} onClick={() => onSelect(selectedIndex + 1)}><ChevronRight size={16}/></button>
        </div>
      </header>
      <div ref={viewport} className="ws-studio-viewport ws-builder-canvas" data-compact={compact}>
        <div className="ws-studio-track">
          <div className="ws-studio-trigger"><span className="ws-studio-node-icon"><Play size={18}/></span><div className="min-w-0"><span className="ws-studio-kicker">Start · Trigger</span><p className="break-words text-sm font-semibold">{trigger}</p></div></div>
          {steps.map((step, index) => {
            const Icon = step.type === 'action' ? Plug : step.type === 'http' ? Globe : step.type === 'condition' ? GitBranch : Braces;
            const current = selectedIndex === index;
            return <div key={String(step.id ?? index) + ':' + index} ref={current ? selectedNode : undefined} className="ws-studio-segment">
              <div className="ws-studio-edge"><span/><small>{steps[index-1]?.type === 'condition' ? 'True · continue' : 'Next'}</small><ArrowDown size={14}/></div>
              <div className="ws-studio-node" data-selected={current} data-type={String(step.type)}>
                <button type="button" aria-label={'Select node ' + (index + 1)} aria-pressed={current} onClick={() => onSelect(index)} className="ws-studio-node-main">
                  <span className="ws-studio-node-icon"><Icon size={18}/></span>
                  <span className="min-w-0 flex-1"><span className="ws-studio-kicker">{String(index + 1).padStart(2,'0')} · {typeLabel(step)}</span><strong className="block break-words text-sm">{String(step.name || 'Untitled step')}</strong>{!compact && <small className="ws-studio-summary">{summary(step)}</small>}</span>
                  {current && <span className="ws-studio-selection" aria-hidden="true"/>}
                </button>
                {current && <div className="ws-studio-node-actions">
                  <span>Selected</span>
                  <button type="button" aria-label={'Move node ' + (index + 1) + ' up'} disabled={index === 0} onClick={() => onMove(index,index-1)} className="ab-icon-button disabled:opacity-30"><ArrowUp size={15}/></button>
                  <button type="button" aria-label={'Move node ' + (index + 1) + ' down'} disabled={index === steps.length-1} onClick={() => onMove(index,index+1)} className="ab-icon-button disabled:opacity-30"><ArrowDown size={15}/></button>
                  <button type="button" aria-label={'Remove node ' + (index + 1)} onClick={() => onRemove(index)} className="ab-icon-button text-rose-600"><Trash2 size={15}/></button>
                </div>}
              </div>
              {step.type === 'condition' && <div className="ws-studio-branch"><GitBranch size={15}/><span><strong>False · </strong>{falsePath(step,index,steps.length)}</span></div>}
              {current && steps.length < 20 && <div className="ws-studio-insert"><Plus size={14}/><span>Insert after</span>{['transform','condition','action','http'].map(type => <button key={type} type="button" onClick={() => onAdd(type,index)} className="rounded-md border border-[var(--ab-border)] bg-[var(--ab-surface)] px-2 py-1 capitalize">{type === 'http' ? 'API call' : type}</button>)}</div>}
            </div>;
          })}
          {steps.length === 0 && <button type="button" onClick={() => onAdd('transform',-1)} className="ab-secondary-button mt-4 w-full">Add first step</button>}
          <div className="ws-studio-edge"><span/><ArrowDown size={14}/></div>
          <div className="ws-studio-end"><CircleStop size={15}/> End of workflow</div>
        </div>
      </div>
    </section>
  );
}
