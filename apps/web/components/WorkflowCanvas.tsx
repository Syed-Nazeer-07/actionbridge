'use client';

import { ArrowDown, ArrowUp, Braces, GitBranch, Play, Plug, Plus, Trash2 } from 'lucide-react';
type Step = Record<string, unknown>;

const typeLabel = (step: Step) => step.type === 'action' ? 'Provider action' : step.type === 'condition' ? 'Condition' : 'Transform';

export function WorkflowCanvas({ steps, trigger, selectedIndex, onSelect, onMove, onRemove, onAdd }: {
  steps: Step[]; trigger: string; selectedIndex: number;
  onSelect: (index: number) => void; onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void; onAdd: (type: string, after: number) => void;
}) {
  return (
    <section aria-label="Workflow canvas" className="ws-builder-canvas min-w-0 space-y-3 rounded-xl border border-[var(--ab-border)] p-3 sm:p-4">
      <div><h4 className="text-sm font-semibold">Execution canvas</h4><p className="mt-1 text-xs text-[var(--ab-muted-text)]">Select a step to edit its configuration.</p></div>
      <div className="mx-auto max-w-sm rounded-lg border border-[var(--ab-border)] bg-[var(--ab-surface)] p-3">
        <div className="flex items-center gap-2"><Play size={16} className="text-[var(--ab-accent)]"/><span className="text-xs font-semibold">Trigger</span></div><p className="mt-1 text-sm">{trigger}</p>
      </div>
      {steps.map((step, index) => {
        const Icon = step.type === 'action' ? Plug : step.type === 'condition' ? GitBranch : Braces;
        const prior = steps[index - 1];
        const current = selectedIndex === index;
        return <div key={String(step.id ?? index) + ':' + index} className="mx-auto max-w-sm space-y-2">
          <div className="flex items-center justify-center gap-2 text-xs text-[var(--ab-muted-text)]"><ArrowDown size={16} />{prior?.type === 'condition' ? 'True → continue' : 'Next'}</div>
          <div className={'ws-builder-node overflow-hidden rounded-xl border bg-[var(--ab-surface)] ' + (current ? 'border-indigo-500 ring-2 ring-indigo-500/15' : 'border-[var(--ab-border)]')}>
            <button type="button" aria-label={'Select node ' + (index + 1)} aria-pressed={current} onClick={() => onSelect(index)} className="flex w-full items-start gap-3 p-3 text-left">
              <span className="rounded-lg bg-[var(--ab-surface-muted)] p-2"><Icon size={18} className="text-[var(--ab-accent)]"/></span>
              <span className="min-w-0 flex-1"><span className="block text-[11px] font-medium text-[var(--ab-muted-text)]">{index + 1} · {typeLabel(step)}</span><span className="mt-1 block break-words text-sm font-semibold">{String(step.name ?? 'Untitled step')}</span>{step.type === 'action' && <span className="mt-1 block break-all font-mono text-xs text-[var(--ab-muted-text)]">{String(step.toolName || 'Choose provider tool')}</span>}</span>
            </button>
            <div className="flex justify-end gap-1 border-t border-[var(--ab-border)] px-2 py-1.5">
              <button type="button" aria-label={'Move node ' + (index + 1) + ' up'} disabled={index === 0} onClick={() => onMove(index,index-1)} className="ab-icon-button disabled:opacity-30"><ArrowUp size={15}/></button>
              <button type="button" aria-label={'Move node ' + (index + 1) + ' down'} disabled={index === steps.length-1} onClick={() => onMove(index,index+1)} className="ab-icon-button disabled:opacity-30"><ArrowDown size={15}/></button>
              <button type="button" aria-label={'Remove node ' + (index + 1)} onClick={() => onRemove(index)} className="ab-icon-button text-rose-600"><Trash2 size={15}/></button>
            </div>
          </div>
          {step.type === 'condition' && <div className="ml-5 border-l-2 border-amber-500 pl-3 py-1.5 text-xs text-[var(--ab-muted-text)]"><span className="font-semibold text-amber-700 dark:text-amber-300">False → </span>{step.onFalse === 'skip_next' ? (index + 2 < steps.length ? 'Skip node ' + (index + 2) + ', resume at node ' + (index + 3) : (index + 1 < steps.length ? 'Skip next node and finish' : 'Finish workflow')) : 'Stop workflow'}</div>}
          {current && steps.length < 20 && <div className="flex flex-wrap items-center gap-1.5 text-xs"><Plus size={14}/><span>Insert after:</span>{['transform','condition','action'].map(type => <button key={type} type="button" onClick={() => onAdd(type,index)} className="rounded-md border border-[var(--ab-border)] bg-[var(--ab-surface)] px-2 py-1 capitalize">{type}</button>)}</div>}
        </div>;
      })}
      <div className="mx-auto max-w-sm text-center text-xs text-[var(--ab-muted-text)]"><ArrowDown size={16} className="mx-auto my-2"/><span className="inline-block rounded-full border border-[var(--ab-border)] bg-[var(--ab-surface)] px-4 py-2">End of workflow</span></div>
      {steps.length === 0 && <button type="button" onClick={() => onAdd('transform',-1)} className="ab-secondary-button">Add first step</button>}
    </section>
  );
}
