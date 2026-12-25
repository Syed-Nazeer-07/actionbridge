'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useConfirm } from '@/components/app/ConfirmProvider';
import { AppIcon, PageHeader, Tag } from '@/components/app/ui';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { useToast } from '@/components/ToastProvider';
import { ToggleSwitch } from '@/components/ToggleSwitch';
import { ApiClientError, apiFetch } from '@/lib/api';
import { providerName } from '@/lib/provider-directory';

interface JsonSchemaProp {
  type?: string;
  description?: string;
  enum?: string[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
}

interface ToolCatalogEntry {
  name: string;
  title: string;
  description: string;
  provider: string;
  actionType: string;
  requiredScopes: string[];
  connected: boolean;
  scopesSatisfied: boolean;
  missingScopes: string[];
  requireApproval: boolean;
  inputJsonSchema: {
    properties?: Record<string, JsonSchemaProp>;
    required?: string[];
  };
}

export default function ToolExplorerPage() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<ToolCatalogEntry[]>('explorer');
  const [tools, setTools] = useState(() => snapshot ?? []);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [selectedName, setSelectedName] = useState<string>('');
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [accessFilter, setAccessFilter] = useState('all');
  const [actionFilter, setActionFilter] = useState('all');
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const executing = useRef(false);
  const catalogBusy = useRef(false);
  const [editorMode, setEditorMode] = useState<'form' | 'json'>('form');
  const [argsObj, setArgsObj] = useState<Record<string, unknown>>({});
  const [argsJson, setArgsJson] = useState('{}');
  const [approvalIdInput, setApprovalIdInput] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ durationMs?: number; data?: unknown } | null>(null);
  const [copiedResult, setCopiedResult] = useState(false);
  const [loading, setLoading] = useState(() => !snapshot);
  const [execError, setExecError] = useState<{
    code: string;
    message: string;
    approvalId?: string;
  } | null>(null);

  useEffect(() => {
    apiFetch<{ tools: ToolCatalogEntry[] }>('/api/tools')
      .then((res) => {
        setTools(res.tools);
        saveSnapshot(res.tools);
        if (res.tools[0]) {
          selectTool(res.tools[0]);
        }
      })
      .catch((err) => setCatalogError(err instanceof Error ? err.message : 'Unable to load tool catalog.'))
      .finally(() => { setLoading(false); setLoadingCatalog(false); });
  }, []);

  const selectTool = (tool: ToolCatalogEntry) => {
    setSelectedName(tool.name);
    setCopiedResult(false);
    setEditorMode('form');
    setResult(null);
    setExecError(null);
    setApprovalIdInput('');

    const skeleton: Record<string, unknown> = {};
    const props = tool.inputJsonSchema.properties ?? {};
    const reqSet = new Set(tool.inputJsonSchema.required ?? []);
    for (const [key, prop] of Object.entries(props)) {
      if (prop.default !== undefined) {
        skeleton[key] = prop.default;
      } else if (reqSet.has(key)) {
        if (prop.type === 'number' || prop.type === 'integer') continue;
        else if (prop.type === 'boolean') skeleton[key] = false;
        else if (prop.type === 'array') skeleton[key] = [];
        else if (prop.type === 'object') skeleton[key] = {};
        else skeleton[key] = '';
      }
    }
    setArgsObj(skeleton);
    setArgsJson(JSON.stringify(skeleton, null, 2));
  };

  const updateFormField = (key: string, value: unknown) => {
    const next = { ...argsObj };
    if (value === '' || value === undefined) {
      delete next[key];
    } else {
      next[key] = value;
    }
    setApprovalIdInput('');
    setArgsObj(next);
    setArgsJson(JSON.stringify(next, null, 2));
  };

  const handleRawJsonChange = (raw: string) => {
    setApprovalIdInput('');
    setArgsJson(raw);
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        setArgsObj(parsed as Record<string, unknown>);
      }
    } catch {
      // let execution show validation error
    }
  };

  const selectedTool = tools.find((t) => t.name === selectedName);
  const filtered = tools.filter((t) => {
    if (providerFilter !== 'all' && t.provider !== providerFilter) return false;
    if (actionFilter !== 'all' && t.actionType !== actionFilter) return false;
    const authorized = t.connected && t.scopesSatisfied;
    if (accessFilter === 'authorized' && !authorized) return false;
    if (accessFilter === 'blocked' && authorized) return false;
    const query = search.trim().toLowerCase();
    if (query && ![t.name, t.title, t.description, t.provider].some(value => value.toLowerCase().includes(query))) return false;
    return true;
  });

  const refreshCatalog = async () => {
    if (loadingCatalog || catalogBusy.current || executing.current) return;
    catalogBusy.current = true;
    setRefreshing(true);
    setCatalogError(null);
    try {
      const response = await apiFetch<{ tools: ToolCatalogEntry[] }>('/api/tools');
      setTools(response.tools);
      saveSnapshot(response.tools);
      if (!response.tools.some(tool => tool.name === selectedName)) {
        if (response.tools[0]) selectTool(response.tools[0]);
        else { setSelectedName(''); setResult(null); setExecError(null); }
      }
    } catch (err) { setCatalogError(err instanceof Error ? err.message : 'Unable to refresh tools.'); }
    finally { catalogBusy.current = false; setRefreshing(false); }
  };

  const executeSelected = async () => {
    if (!selectedTool || executing.current || catalogBusy.current) return;
    setExecError(null);
    setResult(null);

    let parsedArgs: Record<string, unknown>;
    try {
      parsedArgs = editorMode === 'json' ? JSON.parse(argsJson || '{}') : argsObj;
      if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) throw new Error('Expected object');
      if (Object.hasOwn(parsedArgs, '_approvalId') || Object.hasOwn(parsedArgs, '_idempotencyKey')) throw new Error('Reserved fields');
    } catch {
      setExecError({ code: 'VALIDATION_ERROR', message: 'Arguments must be a JSON object without reserved approval or idempotency fields.' });
      return;
    }

    const properties = selectedTool.inputJsonSchema.properties ?? {};
    const invalid: string[] = [];
    for (const key of selectedTool.inputJsonSchema.required ?? []) {
      if (!Object.hasOwn(parsedArgs, key) || parsedArgs[key] === undefined || parsedArgs[key] === '') invalid.push(key + ' is required');
    }
    for (const [key, prop] of Object.entries(properties)) {
      if (!Object.hasOwn(parsedArgs, key)) continue;
      const val = parsedArgs[key];
      if (prop.type === 'object' && (!val || typeof val !== 'object' || Array.isArray(val))) invalid.push(key + ' must be an object');
      if (prop.type === 'array' && !Array.isArray(val)) invalid.push(key + ' must be an array');
      if ((prop.type === 'number' || prop.type === 'integer') && (typeof val !== 'number' || !Number.isFinite(val) || (prop.type === 'integer' && !Number.isInteger(val)))) invalid.push(key + ' must be a valid ' + prop.type);
    }
    if (invalid.length) { setExecError({code:'VALIDATION_ERROR',message:invalid.join('; ')}); return; }

    if (selectedTool.actionType !== 'read' && !(await confirm({
      title: `Run ${selectedTool.title}?`,
      body: 'Submit this ' + selectedTool.actionType + ' operation? It may change the connected service, subject to approval rules.',
      action: 'Run it', cancel: 'Go back', danger: selectedTool.actionType === 'destructive',
    }))) return;
    if (executing.current || catalogBusy.current) return;
    executing.current = true;
    setRunning(true);
    try {
      const res = await apiFetch<{ durationMs?: number; data?: unknown }>(
        `/api/tools/${selectedTool.name}/execute`,
        {
          method: 'POST',
          body: JSON.stringify({
            arguments: parsedArgs,
            ...(approvalIdInput.trim() ? { approvalId: approvalIdInput.trim() } : {}),
          }),
        }
      );
      setResult(res);
      setApprovalIdInput('');
      toast.success(`Executed ${selectedTool.name} (${res.durationMs ?? 0}ms).`);
    } catch (err) {
      if (err instanceof ApiClientError) {
        const metaApproval =
          typeof err.metadata?.approvalId === 'string' ? err.metadata.approvalId : undefined;
        if (metaApproval) setApprovalIdInput(metaApproval);
        setExecError({
          code: err.code,
          message: err.message,
          approvalId: metaApproval,
        });
      } else {
        setExecError({ code: 'ERROR', message: 'Tool execution failed.' });
      }
    } finally {
      executing.current = false;
      setRunning(false);
    }
  };


  const schemaProps = Object.entries(selectedTool?.inputJsonSchema.properties ?? {});
  const requiredFields = new Set(selectedTool?.inputJsonSchema.required ?? []);

  const ready = (tool: ToolCatalogEntry) => tool.connected && tool.scopesSatisfied;
  const busy = loadingCatalog || running || refreshing;
  const clearFilters = () => { setSearch(''); setProviderFilter('all'); setAccessFilter('all'); setActionFilter('all'); };

  return (
    <div className="ws-page">
      <PageHeader title="Try a tool" intro="Run one action yourself to check a connection, with the same rules your AI clients get." />

      <div className="ws-split">
        <section aria-label="Tool catalog" aria-busy={loading} className="ws-card">
          <div className="ws-card-head">
            <div><h2>Tool catalog</h2><p>{loading ? 'Loading…' : catalogError && !tools.length ? 'Unavailable' : `${tools.filter(ready).length} ready of ${tools.length}`}</p></div>
            <button type="button" disabled={busy} onClick={() => void refreshCatalog()} className="ws-btn ws-btn-sm" aria-label="Refresh tool catalog">{refreshing ? 'Refreshing…' : 'Refresh'}</button>
          </div>
          <div className="ws-stack !gap-2 px-[18px] pb-3">
            <input className="ws-input" type="text" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search tools" placeholder="Search tools" />
            <div className="flex flex-wrap gap-2">
              <select className="ws-input !w-auto ws-grow !min-w-[8.5rem]" aria-label="App filter" value={providerFilter} onChange={(e) => setProviderFilter(e.target.value)}>
                <option value="all">All apps</option>
                {Array.from(new Set(tools.map((tool) => tool.provider))).map((p) => <option key={p} value={p}>{providerName(p)}</option>)}
              </select>
              <select className="ws-input !w-auto ws-grow !min-w-[8.5rem]" aria-label="Operation filter" value={actionFilter} onChange={(e) => setActionFilter(e.target.value)}>
                <option value="all">Reads and writes</option><option value="read">Reads</option><option value="write">Writes</option><option value="destructive">Deletes</option>
              </select>
              <select className="ws-input !w-auto ws-grow !min-w-[8.5rem]" aria-label="Access filter" value={accessFilter} onChange={(e) => setAccessFilter(e.target.value)}>
                <option value="all">Any access</option><option value="authorized">Ready</option><option value="blocked">Not ready</option>
              </select>
            </div>
            {catalogError && <p role="alert" className="ws-notice" data-tone="deny">{catalogError}{tools.length ? ' Showing last loaded catalog.' : ' Refresh to retry.'}</p>}
            <p className="ws-small ws-muted">{filtered.length} of {tools.length} tools</p>
          </div>
          {!loading && filtered.length === 0 && !catalogError && <div className="ws-empty"><p>No matching tools.</p><button type="button" className="ws-btn ws-btn-sm" onClick={clearFilters}>Clear filters</button></div>}
          <div className="ws-list max-h-[62vh] overflow-y-auto border-t border-[var(--ab-border)]">
            {filtered.map((t) => (
              <button key={t.name} type="button" disabled={busy} aria-current={t.name === selectedName} aria-pressed={t.name === selectedName} onClick={() => selectTool(t)}>
                <AppIcon provider={t.provider} size={28} />
                <span className="ws-grow min-w-0"><strong>{t.title}</strong><span className="block ws-small ws-muted ws-break"><code>{t.name}</code></span></span>
                <Tag tone={ready(t) ? 'ok' : undefined}>{ready(t) ? (t.actionType === 'read' ? 'reads' : 'writes') : 'Not ready'}</Tag>
              </button>
            ))}
          </div>
        </section>

        {selectedTool ? (
          <section aria-label="Tool request" className="ws-card ws-pad ws-stack">
            <div className="ws-between">
              <div className="flex min-w-0 items-center gap-3">
                <AppIcon provider={selectedTool.provider} size={36} />
                <div className="min-w-0"><h2 className="ws-break">{selectedTool.title}</h2><code className="ws-break ws-small ws-muted">{selectedTool.name}</code></div>
              </div>
              <Tag tone={ready(selectedTool) ? 'ok' : 'wait'}>{selectedTool.connected ? (selectedTool.scopesSatisfied ? 'Ready' : 'Missing OAuth scope') : 'App not connected'}</Tag>
            </div>
            <p className="ws-muted">{selectedTool.description}</p>
            <div className="ws-notice" data-tone={selectedTool.actionType === 'read' && !selectedTool.requireApproval ? 'ok' : undefined}>
              <span><strong>{selectedTool.actionType === 'read' ? 'Only reads. ' : selectedTool.actionType === 'write' ? 'Writes to the app. ' : 'Deletes data. '}</strong>{selectedTool.requireApproval ? 'Your rules ask for approval first.' : 'Your rules do not ask for approval; the server still enforces access.'}</span>
              {!ready(selectedTool) && <Link href={'/integrations?app=' + selectedTool.provider} className="ws-btn ws-btn-sm">Connect {providerName(selectedTool.provider)}</Link>}
            </div>

            <fieldset disabled={busy} className="ws-stack min-w-0">
              <div className="ws-between">
                <h3>Inputs</h3>
                <div className="ws-seg">
                  <button type="button" aria-pressed={editorMode === 'form'} onClick={() => { try { const parsed = JSON.parse(argsJson); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(); setEditorMode('form'); } catch { toast.error('Fix the JSON object before switching to form mode.'); } }}>Form Mode</button>
                  <button type="button" aria-pressed={editorMode === 'json'} onClick={() => setEditorMode('json')}>Raw JSON</button>
                </div>
              </div>

              {editorMode === 'json' ? (
                <textarea className="ws-input ws-mono" aria-label="Tool arguments JSON" rows={9} value={argsJson} onChange={(e) => handleRawJsonChange(e.target.value)} />
              ) : schemaProps.length === 0 ? (
                <p className="ws-muted ws-small">This tool needs no inputs.</p>
              ) : schemaProps.map(([key, prop]) => {
                const val = argsObj[key];
                const isRequired = requiredFields.has(key);
                const id = 'tool-field-' + key;
                return (
                  <div key={key} className="ws-stack !gap-1">
                    <label htmlFor={id} className="ws-small font-semibold">{key}{isRequired && <span className="text-[var(--ab-deny)]"> *</span>}<span className="ws-muted font-normal"> {prop.type ?? 'any'}</span></label>
                    {prop.description && <p className="ws-small ws-muted">{prop.description}</p>}
                    {prop.enum ? (
                      <select id={id} className="ws-input" value={String(val ?? '')} onChange={(e) => updateFormField(key, e.target.value)}>
                        <option value="">{isRequired ? 'Select a value' : 'Not set'}</option>
                        {prop.enum.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
                      </select>
                    ) : prop.type === 'boolean' ? (
                      <div><ToggleSwitch ariaLabel={`Toggle ${key}`} checked={Boolean(val)} onChange={(c) => updateFormField(key, c)} /></div>
                    ) : prop.type === 'number' || prop.type === 'integer' ? (
                      <input id={id} className="ws-input" type="number" min={prop.minimum} max={prop.maximum} step={prop.type === 'integer' ? 1 : 'any'} value={val === undefined ? '' : Number(val)} onChange={(e) => updateFormField(key, e.target.value === '' ? '' : Number(e.target.value))} />
                    ) : prop.type === 'array' || prop.type === 'object' ? (
                      <textarea id={id} className="ws-input ws-mono" rows={3} value={typeof val === 'string' ? val : JSON.stringify(val ?? (prop.type === 'array' ? [] : {}), null, 2)}
                        onChange={(e) => { try { updateFormField(key, JSON.parse(e.target.value)); } catch { updateFormField(key, e.target.value); } }} />
                    ) : (
                      <input id={id} className="ws-input" type="text" value={String(val ?? '')} onChange={(e) => updateFormField(key, e.target.value)} placeholder={prop.default !== undefined ? String(prop.default) : ''} />
                    )}
                  </div>
                );
              })}

              {selectedTool.requireApproval && (
                <label className="ws-field">Approval ID, if you already approved this request
                  <input className="ws-input ws-mono" type="text" value={approvalIdInput} onChange={(e) => setApprovalIdInput(e.target.value)} placeholder="Filled in for you after a request needs approval" />
                </label>
              )}
            </fieldset>

            <div className="ws-between">
              <span className="ws-small ws-muted ws-break">Required scopes: {selectedTool.requiredScopes.join(', ') || 'none'}</span>
              <button type="button" className="ws-btn ws-btn-pri" disabled={busy} onClick={executeSelected}>{running ? 'Executing...' : 'Execute Tool'}</button>
            </div>

            {execError && (
              <div role="alert" className="ws-notice ws-stack !gap-2" data-tone="wait">
                <strong>{execError.code}</strong>
                <p>{execError.message}</p>
                {execError.approvalId && <div className="ws-row"><Link href="/approvals" className="ws-btn ws-btn-sm ws-btn-pri">Go to Approvals</Link><code className="ws-break ws-small">approvalId: {execError.approvalId}</code></div>}
              </div>
            )}

            {result !== null && (
              <div className="ws-stack !gap-2">
                <div className="ws-between">
                  <h3>Result{result.durationMs !== undefined ? ` in ${result.durationMs} ms` : ''}</h3>
                  <button type="button" className="ws-btn ws-btn-sm" onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
                      setCopiedResult(true); toast.success('Copied response JSON.'); setTimeout(() => setCopiedResult(false), 1500);
                    } catch { toast.error('Clipboard unavailable. Select and copy the response manually.'); }
                  }}>{copiedResult ? 'Copied' : 'Copy'}</button>
                </div>
                <pre className="ws-code max-h-96">{JSON.stringify(result, null, 2)}</pre>
              </div>
            )}
          </section>
        ) : (
          <div className="ws-card ws-empty"><p>Choose a tool from the catalog to see its inputs.</p></div>
        )}
      </div>
    </div>
  );
}
