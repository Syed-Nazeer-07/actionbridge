'use client';

import { Check, Copy, Play, Search, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ProviderBadge } from '@/components/ProviderIcon';
import { PageSkeleton } from '@/components/Skeleton';
import { useToast } from '@/components/ToastProvider';
import { ToggleSwitch } from '@/components/ToggleSwitch';
import { ApiClientError, apiFetch } from '@/lib/api';

interface JsonSchemaProp {
  type?: string;
  description?: string;
  enum?: string[];
  default?: unknown;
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
  const [tools, setTools] = useState<ToolCatalogEntry[]>([]);
  const [selectedName, setSelectedName] = useState<string>('');
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [editorMode, setEditorMode] = useState<'form' | 'json'>('form');
  const [argsObj, setArgsObj] = useState<Record<string, unknown>>({});
  const [argsJson, setArgsJson] = useState('{}');
  const [approvalIdInput, setApprovalIdInput] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ durationMs?: number; data?: unknown } | null>(null);
  const [copiedResult, setCopiedResult] = useState(false);
  const [loading, setLoading] = useState(true);
  const [execError, setExecError] = useState<{
    code: string;
    message: string;
    approvalId?: string;
  } | null>(null);

  useEffect(() => {
    apiFetch<{ tools: ToolCatalogEntry[] }>('/api/tools')
      .then((res) => {
        setTools(res.tools);
        if (res.tools[0]) {
          selectTool(res.tools[0]);
        }
      })
      .catch((err) => setExecError({ code: 'CATALOG_LOAD_FAILED', message: err instanceof Error ? err.message : 'Unable to load tool catalog.' }))
      .finally(() => setLoading(false));
  }, []);

  const selectTool = (tool: ToolCatalogEntry) => {
    setSelectedName(tool.name);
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
        if (prop.type === 'number' || prop.type === 'integer') skeleton[key] = 10;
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
    if (value === '' && !selectedTool?.inputJsonSchema.required?.includes(key)) {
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
    if (
      search.trim() &&
      !t.name.toLowerCase().includes(search.toLowerCase()) &&
      !t.provider.toLowerCase().includes(search.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  const executeSelected = async () => {
    if (!selectedTool || running) return;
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

    if (selectedTool.actionType !== 'read' && !window.confirm('Submit this ' + selectedTool.actionType + ' operation? It may change the connected service, subject to approval rules.')) return;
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
      setRunning(false);
    }
  };

  if (loading) return <PageSkeleton rows={3} />;

  const schemaProps = Object.entries(selectedTool?.inputJsonSchema.properties ?? {});
  const requiredFields = new Set(selectedTool?.inputJsonSchema.required ?? []);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Tool Explorer</h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Inspect Zod-derived schemas and run authorized provider operations against live
          connections.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-2xs lg:col-span-4 dark:border-zinc-800 dark:bg-[#111114]">
          <div className="relative mb-3">
            <Search className="absolute top-2.5 left-3 h-4 w-4 text-zinc-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search tools"
              placeholder={'Search ' + tools.length + ' tools…'}
              className="w-full rounded-lg border border-zinc-300 bg-white py-2 pr-3 pl-9 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            />
          </div>

          <div className="mb-3 flex flex-wrap gap-1">
            {['all', 'youtube', 'github', 'notion', 'slack', 'google-calendar'].map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setProviderFilter(p)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                  providerFilter === p
                    ? 'bg-indigo-600 text-white'
                    : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-400'
                }`}
              >
                {p === 'google-calendar' ? 'calendar' : p}
              </button>
            ))}
          </div>

          <p className="mb-2 text-xs text-zinc-500">{filtered.length} of {tools.length} tools</p>
          {filtered.length === 0 && <p className="p-3 text-xs text-zinc-500">No matching tools.</p>}
          <div className="max-h-[560px] space-y-1 overflow-y-auto pr-1">
            {filtered.map((t) => (
              <button
                key={t.name}
                type="button"
                disabled={running}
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
                  {t.provider} · {t.actionType}
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4 lg:col-span-8">
          {execError?.code === 'CATALOG_LOAD_FAILED' && <div role="alert" className="ab-panel p-4 text-sm text-rose-600">{execError.message} <button type="button" onClick={() => window.location.reload()} className="underline">Retry</button></div>}
          {selectedTool ? (
            <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <ProviderBadge provider={selectedTool.provider} size="sm" />
                  <div>
                    <div className="font-mono text-base font-semibold">{selectedTool.name}</div>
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

              <fieldset disabled={running} className="min-w-0">
              <div className="mt-5 flex items-center justify-between border-b border-zinc-100 pb-3 dark:border-zinc-800">
                <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  Tool Input Arguments
                </span>
                <div className="flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950">
                  <button
                    type="button"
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
                              value={String(val ?? prop.default ?? prop.enum[0] ?? '')}
                              onChange={(e) => updateFormField(key, e.target.value)}
                              className="mt-1.5 w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                            >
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
                  disabled={running}
                  onClick={executeSelected}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  {running ? 'Executing...' : 'Execute Tool'}
                </button>
              </div>

              {execError && (
                <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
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
                  <pre className="max-h-96 overflow-auto p-3.5 font-mono text-xs text-emerald-200">
                    {JSON.stringify(result, null, 2)}
                  </pre>
                </div>
              )}
            </div>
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
