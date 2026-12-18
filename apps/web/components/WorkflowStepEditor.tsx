'use client';

import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2 } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { WorkflowCanvas } from './WorkflowCanvas';

type Step = Record<string, unknown>;
interface Tool {
  name: string;
  title: string;
  provider: string;
  actionType: 'read' | 'write' | 'destructive';
  connected: boolean;
  scopesSatisfied: boolean;
  inputJsonSchema?: { properties?: Record<string, { description?: string; type?: string }>; required?: string[] };
}
const field = 'w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950';
const smallButton = 'rounded-lg border border-zinc-300 p-2 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800';

function parseSteps(value: string): Step[] | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.some((step) => !step || typeof step !== 'object' || Array.isArray(step))) return null;
    return parsed as Step[];
  } catch { return null; }
}

function makeStep(type: string): Step {
  const id = 'step_' + crypto.randomUUID().replaceAll('-', '_');
  if (type === 'action') return { id, name: 'Provider action', type, provider: '', toolName: '', inputMapping: {}, allowAutomatedWrite: false, requireRunApproval: false };
  if (type === 'condition') return { id, name: 'Check condition', type, rules: [{ path: 'trigger.note', operator: 'exists' }], matchMode: 'all', onFalse: 'halt' };
  return { id, name: 'Transform data', type: 'transform', outputTemplate: { message: '{{trigger.note}}' } };
}

function MappingFields({ mapping, onChange, tool, previousSteps, label }: {
  mapping: unknown; onChange: (mapping: Record<string, unknown>) => void; tool?: Tool; previousSteps: Step[]; label: string;
}) {
  const [newKey, setNewKey] = useState('');
  const data = mapping && typeof mapping === 'object' && !Array.isArray(mapping) ? mapping as Record<string, unknown> : {};
  const properties = tool?.inputJsonSchema?.properties ?? {};
  const required = tool?.inputJsonSchema?.required ?? [];
  const keys = Array.from(new Set([...Object.keys(properties), ...Object.keys(data)]));
  const validKey = (key: string) => key.length > 0 && key.length <= 120 && !['__proto__', 'prototype', 'constructor', '_approvalId', '_idempotencyKey'].includes(key) && !Object.hasOwn(data, key);
  const add = () => { const key = newKey.trim(); if (validKey(key)) { onChange({ ...data, [key]: '' }); setNewKey(''); } };
  return (
    <div className="mt-3 space-y-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <h4 className="text-xs font-semibold">{label}</h4>
      {keys.length === 0 && <p className="text-xs text-zinc-500">Add a field to map a value.</p>}
      {keys.map((key) => {
        const present = Object.hasOwn(data, key);
        const value = data[key];
        return (
          <div key={key} className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="break-all text-xs font-medium">{key}{required.includes(key) ? ' *' : ''}</span>
              {present && <button type="button" aria-label={'Remove field ' + key} onClick={() => onChange(Object.fromEntries(Object.entries(data).filter(([k]) => k !== key)))} className="text-xs text-rose-600">Remove</button>}
            </div>
            {properties[key]?.description && <p className="text-xs text-zinc-500">{properties[key].description}</p>}
            {!present ? <button type="button" onClick={() => onChange({ ...data, [key]: properties[key]?.type === 'boolean' ? false : properties[key]?.type === 'number' || properties[key]?.type === 'integer' ? 0 : '' })} className="text-xs font-medium text-indigo-600 dark:text-indigo-400">Set {key}</button> :
              typeof value === 'string' ? <input aria-label={'Mapping ' + key} className={field} value={value} onChange={(event) => onChange({ ...data, [key]: event.target.value })} /> :
              typeof value === 'boolean' ? <label className="flex gap-2 text-xs"><input type="checkbox" checked={value} onChange={(event) => onChange({ ...data, [key]: event.target.checked })} /> {key}</label> :
              typeof value === 'number' ? <input aria-label={'Mapping ' + key} type="number" step="any" className={field} value={value} onChange={(event) => { if (event.target.value !== '' && Number.isFinite(Number(event.target.value))) onChange({ ...data, [key]: Number(event.target.value) }); }} /> :
              <p className="break-all rounded-md bg-zinc-100 p-2 font-mono text-xs dark:bg-zinc-800">{JSON.stringify(value)} · edit structured values in Advanced JSON</p>}
            {present && <select aria-label={'Bind variable to ' + key} className={field + ' text-xs'} value="" onChange={(event) => { if (event.target.value) onChange({ ...data, [key]: event.target.value }); }}>
              <option value="">Insert a variable…</option>
              <option value="{{trigger.note}}">Trigger · note</option>
              {previousSteps.map((step, i) => <option key={i} value={'{{steps.' + String(step.id) + '.data}}'}>{String(step.name ?? step.id)} · output data</option>)}
            </select>}
          </div>
        );
      })}
      <div className="flex gap-2"><input aria-label={label + ' new field'} value={newKey} onChange={(event) => setNewKey(event.target.value)} placeholder="New field name" className={field} /><button type="button" disabled={!validKey(newKey.trim())} onClick={add} className={smallButton + ' shrink-0 text-xs'}>Add field</button></div>
    </div>
  );
}

function ConditionFields({ step, onChange }: { step: Step; onChange: (patch: Step) => void }) {
  const rules = Array.isArray(step.rules) ? step.rules.filter((r): r is Step => !!r && typeof r === 'object' && !Array.isArray(r)) : [];
  const patchRule = (index: number, patch: Step) => onChange({ rules: rules.map((r, i) => i === index ? { ...r, ...patch } : r) });
  return (
    <div className="mt-3 space-y-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <label className="block text-xs font-medium">Match rules<select className={field + ' mt-1'} value={String(step.matchMode ?? 'all')} onChange={(e) => onChange({ matchMode: e.target.value })}><option value="all">All rules (AND)</option><option value="any">Any rule (OR)</option></select></label>
      {rules.map((rule, index) => (
        <div key={index} className="space-y-2 rounded-lg bg-zinc-50 p-3 dark:bg-zinc-900">
          <label className="block text-xs font-medium">Rule {index + 1} path<input className={field + ' mt-1'} value={String(rule.path ?? '')} placeholder="trigger.note" onChange={(e) => patchRule(index, { path: e.target.value })} /></label>
          <label className="block text-xs font-medium">Operator<select className={field + ' mt-1'} value={String(rule.operator ?? 'exists')} onChange={(e) => patchRule(index, { operator: e.target.value })}>{['exists','equals','not_equals','contains','gt','lt'].map((op) => <option key={op} value={op}>{op.replaceAll('_', ' ')}</option>)}</select></label>
          {rule.operator !== 'exists' && <div className="space-y-1">
            <label className="block text-xs font-medium">Value type<select className={field} value={typeof rule.value === 'number' ? 'number' : typeof rule.value === 'boolean' ? 'boolean' : rule.value === null ? 'null' : typeof rule.value === 'object' ? 'structured' : 'string'} onChange={(e) => patchRule(index, { value: e.target.value === 'number' ? 0 : e.target.value === 'boolean' ? false : e.target.value === 'null' ? null : '' })}><option value="string">Text</option><option value="number">Number</option><option value="boolean">Boolean</option><option value="null">Null</option>{rule.value !== null && typeof rule.value === 'object' && <option value="structured">Structured (JSON)</option>}</select></label>
            {typeof rule.value === 'boolean' ? <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={rule.value} onChange={(e) => patchRule(index, { value: e.target.checked })} /> True</label> : typeof rule.value === 'number' ? <input aria-label={'Rule ' + (index + 1) + ' value'} className={field} type="number" step="any" value={rule.value} onChange={(e) => { if (e.target.value !== '') patchRule(index, { value: Number(e.target.value) }); }} /> : rule.value === null ? null : typeof rule.value === 'object' ? <p className="text-xs text-zinc-500">Edit structured values in Advanced JSON.</p> : <input aria-label={'Rule ' + (index + 1) + ' value'} className={field} value={String(rule.value ?? '')} onChange={(e) => patchRule(index, { value: e.target.value })} />}
          </div>}
          <button type="button" disabled={rules.length <= 1} className="text-xs text-rose-600 disabled:opacity-40" onClick={() => onChange({ rules: rules.filter((_, i) => i !== index) })}>Remove rule {index + 1}</button>
        </div>
      ))}
      <button type="button" disabled={rules.length >= 20} className={smallButton + ' text-xs'} onClick={() => onChange({ rules: [...rules, { path: 'trigger.note', operator: 'exists' }] })}>Add rule</button>
    </div>
  );
}

export function WorkflowStepEditor({ value, onChange, trigger = 'Manual trigger' }: { value: string; onChange: (value: string) => void; trigger?: string }) {
  const [mode, setMode] = useState<'visual' | 'canvas' | 'json'>('visual');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [tools, setTools] = useState<Tool[]>([]);
  const [catalogError, setCatalogError] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const steps = parseSteps(value);
  useEffect(() => {
    let active = true;
    apiFetch<{ tools: Tool[] }>('/api/tools').then((res) => {
      if (active) setTools(res.tools.filter((tool) => tool.actionType !== 'destructive'));
    }).catch(() => { if (active) setCatalogError(true); });
    return () => { active = false; };
  }, []);
  const save = (next: Step[]) => onChange(JSON.stringify(next, null, 2));
  const update = (index: number, patch: Step) => {
    if (steps) save(steps.map((step, i) => i === index ? { ...step, ...patch } : step));
  };
  const move = (from: number, to: number) => {
    if (!steps || from === to || to < 0 || to >= steps.length) return;
    const next = [...steps];
    const [step] = next.splice(from, 1);
    if (step) { next.splice(to, 0, step); save(next); setSelectedIndex(to); }
  };
  const addAfter = (type: string, after: number) => {
    if (!steps || steps.length >= 20) return;
    const next = [...steps]; next.splice(after + 1, 0, makeStep(type)); save(next); setSelectedIndex(after + 1);
  };
  const remove = (index: number) => {
    if (!steps) return;
    save(steps.filter((_, i) => i !== index)); setSelectedIndex(Math.max(0, Math.min(index, steps.length - 2)));
  };
  const activeIndex = Math.max(0, Math.min(selectedIndex, (steps?.length ?? 1) - 1));
  const issues = (steps ?? []).flatMap((step,index) => {
    const ids = new Set((steps ?? []).slice(0,index).map((s) => String(s.id)));
    const bindings = JSON.stringify(step.inputMapping ?? step.outputTemplate ?? {});
    const refs = [...bindings.matchAll(/\{\{\s*steps\.([A-Za-z0-9_-]+)(?=\.|\[|\s*\}\})/g)].map((match) => match[1]!);
    if (Array.isArray(step.rules)) for (const rule of step.rules) {
      if (rule && typeof rule === 'object' && typeof rule.path === 'string') {
        const match = /^steps\.([A-Za-z0-9_-]+)(?=\.|\[|$)/.exec(rule.path); if (match) refs.push(match[1]!);
      }
    }
    return [...new Set(refs.filter((id) => !ids.has(id)))].map(id => 'Step ' + (index + 1) + ' references "' + id + '" before it is available.');
  });
  return (
    <section className="min-w-0 space-y-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800" aria-label="Workflow step editor">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h3 className="text-sm font-semibold">Workflow steps</h3><p className="text-xs text-zinc-500">Build a sequence in the order it executes.</p></div>
        <div className="flex rounded-lg border border-zinc-200 p-1 text-xs dark:border-zinc-700">
          {(['visual', 'canvas', 'json'] as const).map((tab) => (
            <button key={tab} type="button" aria-pressed={mode === tab} onClick={() => setMode(tab)} className={'rounded-md px-3 py-1.5 font-medium ' + (mode === tab ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' : 'text-zinc-500')}>{tab === 'visual' ? 'Visual' : tab === 'canvas' ? 'Canvas' : 'Advanced JSON'}</button>
          ))}
        </div>
      </div>
      {mode === 'json' || !steps ? (
        <div>
          {!steps && <p role="alert" className="mb-2 text-xs text-rose-600">Enter a valid JSON array of step objects before switching back to visual editing.</p>}
          <label htmlFor="workflow-steps-json" className="text-xs font-medium">Steps definition</label>
          <textarea id="workflow-steps-json" rows={12} value={value} onChange={(event) => onChange(event.target.value)} className="mt-1.5 w-full rounded-xl border border-zinc-300 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 dark:border-zinc-700" />
          <p className="mt-1 text-xs text-zinc-500">Edit input mappings, transforms, condition rules and step IDs here. Changes are shared with the visual editor.</p>
        </div>
      ) : (
        <>
          {issues.length > 0 && <div role="alert" className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200"><p className="font-semibold">Review step references</p>{issues.map((issue) => <p key={issue}>{issue}</p>)}</div>}
          <div className={mode === 'canvas' ? 'ws-studio-layout' : 'space-y-3'}>
          {mode === 'canvas' && <WorkflowCanvas steps={steps} trigger={trigger} selectedIndex={activeIndex} onSelect={setSelectedIndex} onMove={move} onRemove={remove} onAdd={addAfter} />}
          <div className={mode === 'canvas' ? 'ws-studio-inspector min-w-0 space-y-3' : 'min-w-0 space-y-3'}>
          {mode === 'canvas' && <div className="ws-studio-inspector-head"><div><h4 className="text-sm font-semibold">Step inspector</h4><p className="mt-1 text-xs text-[var(--ab-muted-text)]">{steps.length ? 'Configure step ' + (activeIndex + 1) + ' of ' + steps.length : 'Add a step to begin.'}</p></div><span className="text-xs text-[var(--ab-muted-text)]">Edits sync with JSON</span></div>}
          {mode === 'visual' && <div className="rounded-lg bg-zinc-100 px-3 py-2 text-xs font-medium dark:bg-zinc-800">Trigger → {steps.length} step{steps.length === 1 ? '' : 's'}</div>}
          {steps.map((step, index) => {
            if (mode === 'canvas' && index !== activeIndex) return null;
            const selected = tools.find((tool) => tool.name === step.toolName);
            const action = step.type === 'action';
            return (
              <article key={String(step.id ?? index) + '-' + index} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); if (dragIndex !== null) move(dragIndex, index); setDragIndex(null); }} className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-700">
                <div className="flex flex-wrap items-center gap-2">
                  <span draggable onDragStart={(event) => { setDragIndex(index); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', String(index)); }} onDragEnd={() => setDragIndex(null)} className="cursor-grab text-zinc-400" title="Drag to reorder"><GripVertical size={18} /></span>
                  <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{index + 1} · {String(step.type ?? 'step')}</span>
                  <div className="ml-auto flex gap-1">
                    <button type="button" aria-label={'Move step ' + (index + 1) + ' up'} disabled={index === 0} className={smallButton} onClick={() => move(index, index - 1)}><ArrowUp size={14} /></button>
                    <button type="button" aria-label={'Move step ' + (index + 1) + ' down'} disabled={index === steps.length - 1} className={smallButton} onClick={() => move(index, index + 1)}><ArrowDown size={14} /></button>
                    <button type="button" aria-label={'Remove step ' + (index + 1)} className={smallButton} onClick={() => remove(index)}><Trash2 size={14} /></button>
                  </div>
                </div>
                <label className="mt-2 block text-xs font-medium">Step name<input aria-label={'Step ' + (index + 1) + ' name'} value={String(step.name ?? '')} onChange={(event) => update(index, { name: event.target.value })} className={field + ' mt-1'} /></label>
                {action && <div className="mt-2 space-y-2">
                  <label className="block text-xs font-medium">Provider tool
                    <select aria-label={'Step ' + (index + 1) + ' tool'} className={field + ' mt-1'} value={String(step.toolName ?? '')} onChange={(event) => {
                      const tool = tools.find((item) => item.name === event.target.value);
                      update(index, { toolName: tool?.name ?? '', provider: tool?.provider ?? '', inputMapping: {}, allowAutomatedWrite: false, requireRunApproval:false });
                    }}>
                      <option value="">Select a tool</option>
                      {!selected && typeof step.toolName === 'string' && step.toolName && <option value={step.toolName}>{step.toolName} (unavailable)</option>}
                      {tools.map((tool) => <option key={tool.name} value={tool.name}>{tool.provider} · {tool.title} ({tool.actionType})</option>)}
                    </select>
                  </label>
                  {catalogError && <p className="text-xs text-rose-600">Tool catalog unavailable. Advanced JSON remains available.</p>}
                  {selected && (!selected.connected || !selected.scopesSatisfied) && <p className="text-xs text-amber-700 dark:text-amber-300">Connect the provider and grant required scopes before running this step.</p>}
                  {selected?.actionType === 'write' && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
                    <label className="flex flex-col gap-1 font-medium">Write authorization
                      <select aria-label={'Step '+(index+1)+' write authorization'} className={field} value={step.requireRunApproval===true?'each_run':step.allowAutomatedWrite===true?'automatic':'not_authorized'}
                        onChange={event=>update(index,{requireRunApproval:event.target.value==='each_run',allowAutomatedWrite:event.target.value==='automatic'})}>
                        <option value="not_authorized">Choose authorization</option>
                        <option value="each_run">Ask for approval on each run</option>
                        <option value="automatic">Allow automatic writes</option>
                      </select>
                    </label>
                    <p>{step.requireRunApproval===true?'The run pauses before this write until you review and approve its resolved inputs.':step.allowAutomatedWrite===true?'This write may modify external resources on future runs without per-run confirmation. Review its destination and mapping.':'A write requires an explicit authorization mode before saving.'}</p>
                  </div>}
                </div>}
                {action && <MappingFields key={String(step.id ?? index)} label="Input mapping" mapping={step.inputMapping} tool={selected} previousSteps={steps.slice(0, index)} onChange={(inputMapping) => update(index, { inputMapping, allowAutomatedWrite: false })} />}
                {step.type === 'transform' && <MappingFields key={String(step.id ?? index)} label="Output mapping" mapping={step.outputTemplate} previousSteps={steps.slice(0, index)} onChange={(outputTemplate) => update(index, { outputTemplate })} />}
                {step.type === 'condition' && <ConditionFields step={step} onChange={(patch) => update(index, patch)} />}
                {step.type === 'condition' && <label className="mt-2 block text-xs font-medium">If the condition is false<select className={field + ' mt-1'} value={String(step.onFalse ?? 'halt')} onChange={(event) => update(index, { onFalse: event.target.value })}><option value="halt">Stop workflow</option><option value="skip_next">Skip next step</option></select></label>}
                <p className="mt-2 break-all font-mono text-[11px] text-zinc-500">ID: {String(step.id ?? 'missing')}</p>
                <button type="button" className="mt-2 text-xs font-medium text-indigo-600 underline dark:text-indigo-400" onClick={() => setMode('json')}>Edit {action ? 'input mapping' : step.type === 'condition' ? 'condition rules' : 'output mapping'}</button>
              </article>
            );
          })}
          <div className="flex flex-wrap gap-2">
            {['transform', 'action', 'condition'].map((type) => <button type="button" key={type} disabled={steps.length >= 20} onClick={() => addAfter(type, steps.length - 1)} className="inline-flex items-center gap-1 rounded-lg border border-dashed border-zinc-400 px-3 py-2 text-xs font-medium capitalize disabled:opacity-40"><Plus size={14} /> Add {type}</button>)}
          </div>
          <p className="text-xs text-zinc-500">Reordering can affect references and conditions. Review mappings before saving. Maximum 20 steps.</p>
          </div></div>
        </>
      )}
    </section>
  );
}
