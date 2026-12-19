'use client';

import { providerName } from '@/lib/provider-directory';

import { Check, Copy, Play, Search, ShieldAlert, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ProviderBadge } from '@/components/ProviderIcon';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { useToast } from '@/components/ToastProvider';
import { ToggleSwitch } from '@/components/ToggleSwitch';
import { ApiClientError, apiFetch } from '@/lib/api';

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

    if (selectedTool.actionType !== 'read' && !window.confirm('Submit this ' + selectedTool.actionType + ' operation? It may change the connected service, subject to approval rules.')) return;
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

  return (
    <div className="ws-page space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Tool Explorer</h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Explore available tools and test authorized requests.
        </p>
      </div>

      <div className="ws-explorer-layout">
        <section aria-label="Tool catalog" aria-busy={loading} className="ws-explorer-catalog ab-panel p-4">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-semibold">Tool catalog</h2><p className="mt-1 text-xs text-[var(--ab-muted-text)]">{loading ? "— registered" : catalogError && !tools.length ? "Unavailable" : tools.filter(t=>t.connected && t.scopesSatisfied).length + " authorized · " + tools.length + " registered"}</p></div><button type="button" disabled={loadingCatalog || refreshing || running} onClick={()=>void refreshCatalog()} className="ab-secondary-button" aria-label="Refresh tool catalog"><RefreshCw size={15} className={refreshing ? "animate-spin" : ""}/></button></div>
          <div className="relative mb-3">
            <Search className="absolute top-2.5 left-3 h-4 w-4 text-zinc-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search tools"
              placeholder={loading ? 'Search tools…' : 'Search ' + tools.length + ' tools…'}
              className="w-full rounded-lg border border-zinc-300 bg-white py-2 pr-3 pl-9 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            />
          </div>

          <div className="mb-3 flex flex-wrap gap-1">
            {['all', ...Array.from(new Set(tools.map(tool => tool.provider)))].map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={providerFilter === p}
                onClick={() => setProviderFilter(p)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                  providerFilter === p
                    ? 'bg-indigo-600 text-white'
                    : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-400'
                }`}
              >
                {p === 'all' ? 'All' : providerName(p)}
              </button>
            ))}
          </div>

          <div className="ws-explorer-filters">
            <label className="text-xs font-medium">Operation<select aria-label="Operation filter" value={actionFilter} onChange={e=>setActionFilter(e.target.value)}><option value="all">All operations</option><option value="read">Read</option><option value="write">Write</option><option value="destructive">Destructive</option></select></label>
            <label className="text-xs font-medium">Access<select aria-label="Access filter" value={accessFilter} onChange={e=>setAccessFilter(e.target.value)}><option value="all">All tools</option><option value="authorized">Authorized</option><option value="blocked">Not authorized</option></select></label>
          </div>
          {catalogError && <p role="alert" className="my-2 text-xs text-rose-600 dark:text-rose-300">{catalogError}{tools.length ? ' Showing last loaded catalog.' : ' Refresh to retry.'}</p>}
          <p className="mb-2 text-xs text-zinc-500">{filtered.length} of {tools.length} tools</p>
          {!loading && filtered.length === 0 && !catalogError && <div className="space-y-2 p-3 text-xs text-zinc-500"><p>No matching tools.</p><button type="button" className="ab-secondary-button" onClick={()=>{setSearch('');setProviderFilter('all');setAccessFilter('all');setActionFilter('all');}}>Clear filters</button></div>}
          <div className="ws-explorer-list space-y-1 overflow-y-auto pr-1">
            {filtered.map((t) => (
              <button
                key={t.name}
                type="button"
                disabled={loadingCatalog || running || refreshing}
                aria-pressed={t.name === selectedName}
                onClick={() => selectTool(t)}
                className={`w-full rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                  t.name === selectedName
                    ? 'bg-indigo-50 text-indigo-800 ring-1 ring-inset ring-indigo-500/20 dark:bg-indigo-500/15 dark:text-indigo-200'
                    : 'hover:bg-zinc-100 dark:hover:bg-zinc-800/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono font-medium">{t.name}</span>
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      t.connected && t.scopesSatisfied
                        ? 'bg-emerald-500'
                        : 'bg-zinc-300 dark:bg-zinc-700'
                    }`}
                  />
                </div>
                <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {t.title} · {t.actionType} · {t.connected && t.scopesSatisfied ? "Authorized" : "Not authorized"}
                </div>
              </button>
            ))}
          </div>
        </section>

        <div className="min-w-0 space-y-4">
          {selectedTool ? (
            <section aria-label="Tool request" className="ws-explorer-request ab-panel p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <ProviderBadge provider={selectedTool.provider} size="sm" />
                  <div>
                    <h2 className="break-words text-base font-semibold">{selectedTool.title}</h2><p className="break-all font-mono text-xs text-[var(--ab-muted-text)]">{selectedTool.name}</p>
                    <p className="mt-0.5 text-sm text-zinc-600 dark:text-zinc-400">
                      {selectedTool.description}
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                    selectedTool.connected && selectedTool.scopesSatisfied
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {selectedTool.connected
                    ? selectedTool.scopesSatisfied
                      ? 'Authorized'
                      : 'Missing OAuth scope'
                    : 'Provider disconnected'}
                </span>
              </div>

              <div className="ws-explorer-access"><div><strong>{selectedTool.actionType === 'read' ? 'Read operation' : selectedTool.actionType === 'write' ? 'Write operation' : 'Destructive operation'}</strong><p>{selectedTool.requireApproval ? 'Approval required by current policy.' : 'No approval required by current policy; server enforcement still applies.'}</p></div>{(!selectedTool.connected || !selectedTool.scopesSatisfied) && <Link href="/integrations" className="ab-secondary-button">Manage connection</Link>}</div>
              <fieldset disabled={loadingCatalog || running || refreshing} className="min-w-0">
              <div className="mt-5 flex items-center justify-between border-b border-zinc-100 pb-3 dark:border-zinc-800">
                <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  Tool Input Arguments
                </span>
                <div className="flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950">
                  <button
                    type="button"
                    aria-pressed={editorMode === 'form'}
                    onClick={() => { try { const parsed = JSON.parse(argsJson); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(); setEditorMode('form'); } catch { toast.error('Fix the JSON object before switching to form mode.'); } }}
                    className={`rounded-md px-2.5 py-1 font-medium ${
                      editorMode === 'form'
                        ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                        : 'text-zinc-500'
                    }`}
                  >
                    Form Mode
                  </button>
                  <button
                    type="button"
                    aria-pressed={editorMode === 'json'}
                    onClick={() => setEditorMode('json')}
                    className={`rounded-md px-2.5 py-1 font-medium ${
                      editorMode === 'json'
                        ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                        : 'text-zinc-500'
                    }`}
                  >
                    Raw JSON
                  </button>
                </div>
              </div>

              {editorMode === 'form' ? (
                <div className="mt-4 space-y-3">
                  {schemaProps.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-zinc-200 py-4 text-center text-xs text-zinc-500 dark:border-zinc-800">
                      This tool takes no input parameters.
                    </div>
                  ) : (
                    schemaProps.map(([key, prop]) => {
                      const val = argsObj[key];
                      const isRequired = requiredFields.has(key);
                      return (
                        <div key={key}>
                          <div className="flex items-center justify-between">
                            <label htmlFor={'tool-field-' + key} className="font-mono text-xs font-medium text-zinc-700 dark:text-zinc-300">
                              {key}
                              {isRequired && <span className="ml-1 text-rose-500">*</span>}
                            </label>
                            <span className="font-mono text-[10px] text-zinc-400">
                              {prop.type ?? 'any'}
                            </span>
                          </div>
                          {prop.description && (
                            <p className="mt-0.5 text-[11px] text-zinc-500">{prop.description}</p>
                          )}

                          {prop.enum ? (
                            <select
                              id={'tool-field-' + key}
                              value={String(val ?? '')}
                              onChange={(e) => updateFormField(key, e.target.value)}
                              className="mt-1.5 w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                            >
                              <option value="">{isRequired ? 'Select a value' : 'Not set'}</option>
                              {prop.enum.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          ) : prop.type === 'boolean' ? (
                            <div className="mt-1.5">
                              <ToggleSwitch
                                ariaLabel={`Toggle ${key}`}
                                checked={Boolean(val)}
                                onChange={(c) => updateFormField(key, c)}
                              />
                            </div>
                          ) : prop.type === 'number' || prop.type === 'integer' ? (
                            <input
                              id={'tool-field-' + key}
                              type="number"
                              min={prop.minimum} max={prop.maximum} step={prop.type === 'integer' ? 1 : 'any'}
                              value={val === undefined ? '' : Number(val)}
                              onChange={(e) =>
                                updateFormField(
                                  key,
                                  e.target.value === '' ? '' : Number(e.target.value)
                                )
                              }
                              className="mt-1.5 w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                            />
                          ) : prop.type === 'array' || prop.type === 'object' ? (
                            <textarea
                              id={'tool-field-' + key}
                              rows={3}
                              value={
                                typeof val === 'string'
                                  ? val
                                  : JSON.stringify(val ?? (prop.type === 'array' ? [] : {}), null, 2)
                              }
                              onChange={(e) => {
                                try {
                                  updateFormField(key, JSON.parse(e.target.value));
                                } catch {
                                  updateFormField(key, e.target.value);
                                }
                              }}
                              className="mt-1.5 w-full rounded-lg border border-zinc-300 bg-zinc-950 p-2.5 font-mono text-xs text-zinc-100 dark:border-zinc-700"
                            />
                          ) : (
                            <input
                              id={'tool-field-' + key}
                              type="text"
                              value={String(val ?? '')}
                              onChange={(e) => updateFormField(key, e.target.value)}
                              placeholder={prop.default !== undefined ? String(prop.default) : ''}
                              className="mt-1.5 w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                            />
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              ) : (
                <div className="mt-4">
                  <textarea
                    aria-label="Tool arguments JSON"
                    rows={8}
                    value={argsJson}
                    onChange={(e) => handleRawJsonChange(e.target.value)}
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 font-mono text-xs text-zinc-100"
                  />
                </div>
              )}

              {selectedTool.requireApproval && (
                <div className="mt-4">
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    Optional Approval ID (required after approving in Approvals queue)
                  </label>
                  <input
                    type="text"
                    value={approvalIdInput}
                    onChange={(e) => setApprovalIdInput(e.target.value)}
                    placeholder="Paste approved UUID when retrying..."
                    className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                  />
                </div>
              )}

              </fieldset>
              <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 pt-4 dark:border-zinc-800">
                <span className="font-mono text-[11px] text-zinc-500">
                  Required scopes: {selectedTool.requiredScopes.join(', ') || 'none'}
                </span>
                <button
                  type="button"
                  disabled={loadingCatalog || running || refreshing}
                  onClick={executeSelected}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  {running ? 'Executing...' : 'Execute Tool'}
                </button>
              </div>

              {execError && (
                <div role="alert" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                  <div className="flex items-center gap-2 font-semibold">
                    <ShieldAlert className="h-4 w-4" />
                    <span>{execError.code}</span>
                  </div>
                  <p className="mt-1">{execError.message}</p>
                  {execError.approvalId && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-3">
                      <Link
                        href="/approvals"
                        className="rounded-lg bg-amber-600 px-3 py-1 font-semibold text-white hover:bg-amber-500"
                      >
                        Go to Approvals
                      </Link>
                      <span className="font-mono">approvalId: {execError.approvalId}</span>
                    </div>
                  )}
                </div>
              )}

              {result !== null && (
                <div className="mt-4 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
                  <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs">
                    <span className="font-medium text-emerald-400">
                      Execution Response {result.durationMs !== undefined ? `· ${result.durationMs}ms` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        try { await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
                          setCopiedResult(true); toast.success('Copied response JSON.'); setTimeout(() => setCopiedResult(false), 1500);
                        } catch { toast.error('Clipboard unavailable. Select and copy the response manually.'); }
                      }}
                      className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-200"
                    >
                      {copiedResult ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedResult ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all p-3.5 font-mono text-xs text-emerald-200">
                    {JSON.stringify(result, null, 2)}
                  </pre>
                </div>
              )}
            </section>
          ) : (
            <div className="rounded-xl border border-zinc-200 bg-white p-8 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-[#111114]">
              Select a tool from the catalog to inspect and run it.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
