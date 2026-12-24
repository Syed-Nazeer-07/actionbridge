'use client';

import { PROVIDERS } from '@/lib/provider-directory';

import {
  Activity,
  Check,
  Copy,
  KeyRound,
  Plus,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { useToast } from '@/components/ToastProvider';
import { ToggleSwitch } from '@/components/ToggleSwitch';
import { ApiClientError, apiFetch } from '@/lib/api';

interface EndpointInfo {
  id: string;
  slug: string;
  name: string;
  enabled: boolean;
  allowedProviders: string[];
  requireApprovalForWrites: boolean;
  url: string;
  slugUrl: string;
  protectedResourceMetadataUrl: string;
  authorizationServerMetadataUrl: string;
}

interface McpToken {
  id: string;
  name: string;
  tokenPrefix: string;
  audience: string;
  scopes: string[];
  allowedProviders: string[];
  allowedTools: string[] | null;
  maxCallsPerMinute: number | null;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

interface McpToolPolicy {
  name: string;
  title: string;
  description: string;
  provider: string;
  actionType: 'read' | 'write' | 'destructive';
  enabled: boolean;
  requireApproval: boolean;
  maxCallsPerMinute: number;
  connected: boolean;
  scopesSatisfied: boolean;
}

interface DiagnosticsReport {
  access?: Array<{name:string; decision:string}>;
  checkedAt: string;
  transport: string;
  sdk: string;
  endpointEnabled: boolean;
  databaseHealthy: boolean;
  activeTokensCount: number;
  connectedProviders: string[];
  discoverableToolsCount: number;
  discoverableTools: string[];
  warnings: string[];
}

const ALL_PROVIDERS: string[] = PROVIDERS.map(p=>p.id);

export default function McpServerPage() {
  const { toast } = useToast();
  const [cachedEndpoint, saveEndpoint] = useWorkspaceSnapshot<EndpointInfo | null>('mcp-endpoint');
  const [cachedTokens, saveTokens] = useWorkspaceSnapshot<McpToken[]>('mcp-tokens');
  const [cachedTools, saveTools] = useWorkspaceSnapshot<McpToolPolicy[]>('mcp-tools');
  const [endpoint, setEndpoint] = useState(() => cachedEndpoint ?? null);
  const [tokens, setTokens] = useState(() => cachedTokens ?? []);
  const [tools, setTools] = useState(() => cachedTools ?? []);
  const [endpointReady, setEndpointReady] = useState(false);
  const [tokensReady, setTokensReady] = useState(false);
  const [toolsReady, setToolsReady] = useState(false);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsReport | null>(null);
  const [search, setSearch] = useState('');
  const [providerFilter, setProviderFilter] = useState('all');
  const [riskFilter, setRiskFilter] = useState<'all' | 'read' | 'write'>('all');
  const [setupTab, setSetupTab] = useState<'inspector' | 'json' | 'oauth'>('inspector');
  const [newTokenName, setNewTokenName] = useState('');
  const [newTokenScope, setNewTokenScope] = useState<'mcp:tools' | 'mcp:read'>('mcp:read');
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [tokenDays, setTokenDays] = useState(30);
  const [tokenProviders, setTokenProviders] = useState<string[]>([...ALL_PROVIDERS]);
  const [newAllowedTools, setNewAllowedTools] = useState<string[] | null>(null);
  const [newCallLimit, setNewCallLimit] = useState<number | null>(60);
  const [profile, setProfile] = useState<{id:string;name:string;allowedTools:string[]|null;maxCallsPerMinute:number|null}|null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const tokenMutation = useRef(false);
  const policyMutation = useRef(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [creatingToken, setCreatingToken] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [agentId, setAgentId] = useState('');
  const [checking, setChecking] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [loadingTokens, setLoadingTokens] = useState(cachedTokens === undefined);
  const loadTokens = async (signal?: AbortSignal) => {
    const result = await apiFetch<{ tokens: McpToken[] }>('/api/mcp/tokens', { signal });
    if (signal?.aborted) return;
    setTokens(result.tokens);
    saveTokens(result.tokens);
    setTokensReady(true);
    setLoadingTokens(false);
  };

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const failed = (area: string, error: unknown) => {
      if (!signal.aborted) setError(`Could not load ${area}. ${error instanceof Error ? error.message : ''}`);
    };
    void apiFetch<{ endpoints: EndpointInfo[] }>('/api/mcp/endpoints', { signal }).then(({ endpoints }) => {
      if (signal.aborted) return;
      const next = endpoints[0] ?? null;
      setEndpoint(next);
      saveEndpoint(next);
      setEndpointReady(true);
    }).catch(error => failed('endpoint settings', error));
    void loadTokens(signal).catch(error => {
      if (!signal.aborted) setLoadingTokens(false);
      failed('access tokens', error);
    });
    void apiFetch<{ tools: McpToolPolicy[] }>('/api/mcp/tools', { signal }).then(({ tools }) => {
      if (signal.aborted) return;
      setTools(tools);
      saveTools(tools);
      setToolsReady(true);
    }).catch(error => failed('tool permissions', error));
    return () => controller.abort();
  }, [retry]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success('Copied to clipboard.');
      setTimeout(() => setCopiedKey(null), 1600);
    } catch { toast.error('Clipboard unavailable. Select and copy the text manually.'); }
  };

  const toggleEndpointSetting = async (patch: Partial<EndpointInfo>) => {
    if (!endpoint || !endpointReady || policyMutation.current) return;
    if (patch.requireApprovalForWrites === false && !window.confirm('Allow writes without the endpoint-wide approval requirement? Individual tool approval policies still apply.')) return;
    policyMutation.current = true;
    setSavingPolicy(true);
    const prevEndpoint = endpoint;
    setError(null);
    setEndpoint({ ...endpoint, ...patch });
    try {
      const res = await apiFetch<{ endpoint: EndpointInfo }>(`/api/mcp/endpoints/${endpoint.id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      const confirmed = { ...prevEndpoint, ...res.endpoint };
      setEndpoint(confirmed);
      saveEndpoint(confirmed);
      setDiagnostics(null);
      toast.success('Endpoint settings updated.');
    } catch (err) {
      setEndpoint(prevEndpoint);
      const msg = err instanceof ApiClientError ? err.message : 'Failed to update endpoint.';
      setError(msg);
      toast.error(msg);
    } finally { policyMutation.current = false; setSavingPolicy(false); }
  };

  const toggleProviderAccess = async (provider: string) => {
    if (!endpoint) return;
    const current = new Set(endpoint.allowedProviders.length ? endpoint.allowedProviders : ALL_PROVIDERS);
    if (current.has(provider)) current.delete(provider);
    else current.add(provider);
    if (current.size === 0) { toast.error('Disable the endpoint to block all providers. An empty list means unrestricted access.'); return; }
    await toggleEndpointSetting({ allowedProviders: Array.from(current) });
  };

  const createToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTokenName.trim() || !endpoint || !endpointReady || tokenMutation.current || !tokenProviders.length || revealedToken) return;
    tokenMutation.current = true;
    setCreatingToken(true);
    setError(null);
    try {
      const res = await apiFetch<{ plainToken: string }>('/api/mcp/tokens', {
        method: 'POST',
        body: JSON.stringify({
          endpointId: endpoint?.id,
          name: newTokenName.trim(),
          scopes: [newTokenScope],
          allowedProviders: tokenProviders,
          allowedTools: newAllowedTools,
          maxCallsPerMinute: newCallLimit,
          expiresInDays: tokenDays,
        }),
      });
      setRevealedToken(res.plainToken);
      setDiagnostics(null);
      setNewTokenName('');
      toast.success('MCP access token created. Copy it now—it will not be shown again.');
      await loadTokens().catch(() => setError('Could not refresh access tokens.'));
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Failed to create token.';
      setError(msg);
      toast.error(msg);
    } finally { tokenMutation.current = false; setCreatingToken(false); }
  };

  const saveProfile = async () => {
    if (!profile || tokenMutation.current || !tokensReady || !toolsReady) return;
    tokenMutation.current = true;
    setSavingProfile(true);
    setError(null);
    try {
      await apiFetch(`/api/mcp/tokens/${profile.id}/profile`, {
        method:'PATCH',
        body: JSON.stringify({allowedTools:profile.allowedTools,maxCallsPerMinute:profile.maxCallsPerMinute}),
      });
      setTokens(current => current.map(tok => tok.id === profile.id ? {...tok,allowedTools:profile.allowedTools,maxCallsPerMinute:profile.maxCallsPerMinute} : tok));
      setProfile(null);
      toast.success('Agent credential policy updated.');
      await loadTokens().catch(() => setError('Could not refresh access tokens.'));
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Could not save profile.';
      setError(msg);
      toast.error(msg);
    } finally {tokenMutation.current=false;setSavingProfile(false);}
  };

  const revokeToken = async (id: string) => {
    const token = tokens.find((item) => item.id === id && !item.revokedAt);
    if (!token || !tokensReady || tokenMutation.current || !window.confirm(`Revoke the token “${token.name}”? Clients using it will lose access.`)) return;
    tokenMutation.current = true;
    setRevokingId(id);
    setError(null);
    try {
      await apiFetch(`/api/mcp/tokens/${id}`, { method: 'DELETE' });
      setTokens((current) => current.map((item) => item.id === id ? { ...item, revokedAt: new Date().toISOString() } : item));
      setDiagnostics(null);
      toast.info('MCP token revoked immediately.');
      await loadTokens().catch(() => setError('Could not refresh access tokens.'));
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Failed to revoke token.';
      setError(msg);
      toast.error(msg);
    } finally {
      tokenMutation.current = false;
      setRevokingId(null);
    }
  };

  const updateToolPolicy = async (
    toolName: string,
    patch: { enabled?: boolean; requireApproval?: boolean }
  ) => {
    if (!endpointReady || !toolsReady || policyMutation.current) return;
    if (patch.requireApproval === false && !window.confirm('Remove this tool-specific approval requirement? Endpoint-wide rules still apply.')) return;
    policyMutation.current = true;
    setSavingPolicy(true);
    setError(null);
    const snapshot = tools;
    setTools((prev) => prev.map((t) => (t.name === toolName ? { ...t, ...patch } : t)));
    try {
      await apiFetch(`/api/mcp/tools/${toolName}`, {
        method: 'PATCH',
        body: JSON.stringify({
          endpointId: endpoint?.id,
          ...patch,
        }),
      });
      saveTools(snapshot.map((tool) => tool.name === toolName ? { ...tool, ...patch } : tool));
      setDiagnostics(null);
    } catch (err) {
      setTools(snapshot);
      const msg = err instanceof ApiClientError ? err.message : 'Failed to update tool policy.';
      setError(msg);
      toast.error(msg);
    } finally { policyMutation.current = false; setSavingPolicy(false); }
  };

  const runDiagnostics = async () => {
    if (!endpoint || checking) return;
    setDiagnostics(null);
    setChecking(true);
    setError(null);
    try {
      const res = await apiFetch<{ diagnostics: DiagnosticsReport }>(
        `/api/mcp/endpoints/${endpoint.id}/diagnostics${agentId ? "?agent=" + encodeURIComponent(agentId) : ""}`
      );
      setDiagnostics(res.diagnostics);
      toast.success('Endpoint diagnostics completed.');
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Diagnostics check failed.';
      setError(msg);
      toast.error(msg);
    } finally { setChecking(false); }
  };

  const filteredTools = tools.filter((t) => {
    if (providerFilter !== 'all' && t.provider !== providerFilter) return false;
    if (riskFilter === 'read' && t.actionType !== 'read') return false;
    if (riskFilter === 'write' && t.actionType === 'read') return false;
    if (
      search.trim() &&
      !t.name.toLowerCase().includes(search.toLowerCase()) &&
      !t.title.toLowerCase().includes(search.toLowerCase())
    ) {
      return false;
    }
    return true;
  });


  const profileFields = (
    allowedTools:string[]|null, setAllowedTools:(value:string[]|null)=>void,
    callLimit:number|null, setCallLimit:(value:number|null)=>void,
    eligibleTools:McpToolPolicy[], disabled:boolean
  ) => (
    <div className="space-y-3">
      <label className="flex flex-wrap items-center gap-2 text-xs font-medium">
        Tool access
        <select aria-label="Agent tool access" value={allowedTools === null ? 'inherit' : 'selected'}
          disabled={disabled || !toolsReady} onChange={e=>setAllowedTools(e.target.value==='inherit'?null:[])}
          className="rounded-lg border border-zinc-300 bg-transparent px-2 py-1.5 dark:border-zinc-700">
          <option value="inherit">Inherit endpoint permissions</option>
          <option value="selected">Allow selected tools only</option>
        </select>
      </label>
      {allowedTools !== null && <div className="max-h-44 overflow-y-auto rounded-lg border border-zinc-200 p-2 dark:border-zinc-800">
        {eligibleTools.length === 0 ? <p className="text-xs text-zinc-500">No matching tools available.</p> :
          eligibleTools.map(tool=><label key={tool.name} className="flex items-start gap-2 py-1 text-xs">
            <input type="checkbox" disabled={disabled} checked={allowedTools.includes(tool.name)} onChange={e=>setAllowedTools(e.target.checked?[...allowedTools,tool.name]:allowedTools.filter(name=>name!==tool.name))}/>
            <span>{tool.title} <span className="text-zinc-500">· {tool.provider} · {tool.actionType}</span></span>
          </label>)}
        <p className="mt-2 text-xs text-zinc-500">{allowedTools.length} selected. Zero selected blocks every tool.</p>
      </div>}
      <label className="flex flex-wrap items-center gap-2 text-xs font-medium">Agent call limit
        <input type="number" aria-label="Agent calls per minute" min={1} max={300} value={callLimit??''} placeholder="No extra cap"
          disabled={disabled} onChange={e=>setCallLimit(e.target.value===''?null:Number(e.target.value))}
          className="w-32 rounded-lg border border-zinc-300 bg-transparent px-2 py-1.5 dark:border-zinc-700"/>
        <span className="font-normal text-zinc-500">calls / minute</span>
      </label>
      <p className="text-xs text-zinc-500">Endpoint, provider, scope and approval rules still apply. Leave the call limit blank to use existing tool limits.</p>
    </div>
  );

  const inspectorCmd = endpoint
    ? `npx @modelcontextprotocol/inspector --cli ${endpoint.url} --transport http --method tools/list --header "Authorization: Bearer <YOUR_MCP_TOKEN>"`
    : '';

  const clientJson = endpoint
    ? JSON.stringify(
        {
          servers: {
            actionbridge: {
              type: 'http',
              url: endpoint.url,
              headers: {
                Authorization: 'Bearer <YOUR_MCP_TOKEN>',
              },
            },
          },
        },
        null,
        2
      )
    : '';

  const oauthMetaBlock = endpoint
    ? `Protected Resource Metadata (RFC 9728):\n${endpoint.protectedResourceMetadataUrl}\n\nAuthorization Server Metadata (RFC 8414):\n${endpoint.authorizationServerMetadataUrl}\n\nStreamable HTTP Endpoint:\n${endpoint.url}`
    : '';

  return (
    <div className="ws-page space-y-6" aria-busy={!endpointReady && !error}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">MCP Server</h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Manage your endpoint, client tokens and tool permissions.
          </p>
        </div>
        <label className="flex flex-wrap items-center gap-2 text-sm">Inspect permissions
          <select className="max-w-48 rounded-lg border bg-transparent p-2" disabled={checking} value={agentId} onChange={e=>{setAgentId(e.target.value);setDiagnostics(null);}}>
            <option value="">Endpoint defaults</option>
            {tokens.filter(t=>!t.revokedAt && (!t.expiresAt || Date.parse(t.expiresAt)>Date.now())).map(t=><option value={t.id} key={t.id}>{t.name} · {t.id.slice(0,6)}</option>)}
          </select>
        </label>
        <button
          type="button"
          disabled={checking || !endpoint}
          onClick={runDiagnostics}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-indigo-500"
        >
          <Activity className="h-4 w-4" />
          {checking ? 'Checking…' : 'Run Diagnostics'}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
        >
          <span>{error}</span>
          {(!endpointReady || !tokensReady || !toolsReady) && (
            <button type="button" className="ml-2 underline" onClick={() => {
              setError(null);
              setRetry((attempt) => attempt + 1);
            }}>Retry MCP data</button>
          )}
        </div>
      )}

      {revealedToken && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 dark:border-emerald-500/40 dark:bg-emerald-500/10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                New MCP Access Token (shown once)
              </div>
              <div className="mt-1 break-all font-mono text-xs text-emerald-800 dark:text-emerald-300">
                {revealedToken}
              </div>
            </div>
            <button
              type="button"
              onClick={() => copyText('newToken', revealedToken)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              {copiedKey === 'newToken' ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copiedKey === 'newToken' ? 'Copied' : 'Copy Token'}
            </button>
            <button type="button" onClick={() => setRevealedToken(null)} className="rounded-lg border border-emerald-600 px-3 py-1.5 text-xs font-semibold">Dismiss secret</button>
          </div>
        </div>
      )}

      {diagnostics && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 text-xs dark:border-indigo-500/30 dark:bg-indigo-500/10">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-indigo-950 dark:text-indigo-200">
              Endpoint Diagnostics ({diagnostics.sdk} · {diagnostics.transport})
            </div>
            <span className="font-mono text-indigo-700 dark:text-indigo-300">
              {diagnostics.discoverableToolsCount} discoverable tool(s) ·{' '}
              {diagnostics.activeTokensCount} active token(s)
            </span>
          </div>
          {diagnostics.warnings.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-amber-800 dark:text-amber-300">
              {diagnostics.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          {diagnostics.access && <details className="mt-3"><summary className="cursor-pointer font-medium">Tool permissions and blocked reasons</summary>
            <ul className="mt-2 max-h-72 overflow-auto">{diagnostics.access.map(t=><li key={t.name} className="flex flex-wrap justify-between gap-2 border-b py-2"><code className="break-all">{t.name}</code><span>{t.decision}</span></li>)}</ul>
          </details>}
          {diagnostics.discoverableTools.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {diagnostics.discoverableTools.map((t) => (
                <span
                  key={t}
                  className="rounded-md bg-white px-2 py-0.5 font-mono text-[11px] ring-1 ring-inset ring-indigo-200 dark:bg-zinc-900 dark:ring-indigo-500/30"
                >
                  {t}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {endpoint && (
        <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
            <h2 className="text-sm font-semibold">Endpoint &amp; Security Policy</h2>

            <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-zinc-500">Streamable HTTP Endpoint</span>
                <button
                  type="button"
                  onClick={() => copyText('epUrl', endpoint.url)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400"
                >
                  {copiedKey === 'epUrl' ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  Copy
                </button>
              </div>
              <div className="mt-1 break-all font-mono text-xs">{endpoint.url}</div>
              <div className="mt-2 text-[11px] text-zinc-500">
                OAuth discovery:{' '}
                <span className="break-all font-mono">{endpoint.protectedResourceMetadataUrl}</span>
              </div>
            </div>

            <div className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between rounded-xl border border-zinc-100 bg-zinc-50/50 px-3.5 py-2.5 dark:border-zinc-800/80 dark:bg-zinc-950/50">
                <span className="text-xs font-medium">Endpoint Enabled</span>
                <ToggleSwitch
                  ariaLabel="Endpoint Enabled"
                  disabled={savingPolicy || !endpointReady}
                  checked={endpoint.enabled}
                  onChange={(checked) => void toggleEndpointSetting({ enabled: checked })}
                />
              </div>

              <div className="flex items-center justify-between rounded-xl border border-zinc-100 bg-zinc-50/50 px-3.5 py-2.5 dark:border-zinc-800/80 dark:bg-zinc-950/50">
                <span className="text-xs font-medium">
                  Require Approval for All Write / Destructive Tools
                </span>
                <ToggleSwitch
                  ariaLabel="Require Approval for All Write / Destructive Tools"
                  disabled={savingPolicy || !endpointReady}
                  checked={endpoint.requireApprovalForWrites}
                  tone="amber"
                  onChange={(checked) =>
                    void toggleEndpointSetting({ requireApprovalForWrites: checked })
                  }
                />
              </div>
            </div>

            <div>
              <div className="mb-2 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Allowed Providers
              </div>
              <div className="flex flex-wrap gap-2">
                {ALL_PROVIDERS.map((p) => {
                  const active = endpoint.allowedProviders.length === 0 || endpoint.allowedProviders.includes(p);
                  return (
                    <button
                      key={p}
                      type="button"
                      disabled={savingPolicy || !endpointReady}
                      aria-pressed={active}
                      onClick={() => toggleProviderAccess(p)}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                        active
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                          : 'border-zinc-200 text-zinc-500 dark:border-zinc-700'
                      }`}
                    >
                      {p}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex min-w-0 flex-col justify-between rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-indigo-500" />
                  <h2 className="text-sm font-semibold">Client Connection Instructions</h2>
                </div>
                <div className="flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950">
                  {[
                    { id: 'inspector', label: 'Inspector CLI' },
                    { id: 'json', label: 'VS Code' },
                    { id: 'oauth', label: 'OAuth 2.1' },
                  ].map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={setupTab === t.id}
                      onClick={() => setSetupTab(t.id as 'inspector' | 'json' | 'oauth')}
                      className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                        setupTab === t.id
                          ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                          : 'text-zinc-500 hover:text-zinc-700 dark:text-zinc-400'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-4 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
                <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900 px-3.5 py-2 text-[11px] text-zinc-400">
                  <span>
                    {setupTab === 'inspector'
                      ? 'Official MCP Inspector CLI'
                      : setupTab === 'json'
                        ? 'VS Code · .vscode/mcp.json'
                        : 'RFC 9728 / RFC 8414 Endpoints'}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      copyText(
                        `tab-${setupTab}`,
                        setupTab === 'inspector'
                          ? inspectorCmd
                          : setupTab === 'json'
                            ? clientJson
                            : oauthMetaBlock
                      )
                    }
                    className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300"
                  >
                    {copiedKey === `tab-${setupTab}` ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedKey === `tab-${setupTab}` ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre tabIndex={0} className="max-h-56 overflow-x-auto p-3.5 font-mono text-[11px] leading-relaxed text-zinc-100">
                  {setupTab === 'inspector'
                    ? inspectorCmd
                    : setupTab === 'json'
                      ? clientJson
                      : oauthMetaBlock}
                </pre>
              </div>
            </div>

            <p className="mt-3 text-[11px] text-zinc-500 dark:text-zinc-400">
              {setupTab === 'json'
                ? 'Add this configuration to .vscode/mcp.json. Replace the placeholder locally and keep the file with your token out of version control.'
                : 'Start with a read-only token and allow only the providers your client needs.'}
            </p>
          </div>
        </div>
      )}

      <div className="min-w-0 rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-indigo-500" />
            <h2 className="text-sm font-semibold">MCP Client Access Tokens</h2>
          </div>

          <form onSubmit={createToken} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              required
              value={newTokenName}
              onChange={(e) => setNewTokenName(e.target.value)}
              placeholder="Token label (e.g. Claude Desktop)"
              className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            />
            <select
              aria-label="Token permissions"
              value={newTokenScope}
              onChange={(e) => setNewTokenScope(e.target.value as 'mcp:tools' | 'mcp:read')}
              className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            >
              <option value="mcp:tools">Full Enabled Tools (mcp:tools)</option>
              <option value="mcp:read">Read-Only (mcp:read)</option>
            </select>
            <label className="text-xs">Expires in <select aria-label="Token lifetime" value={tokenDays} onChange={(e) => setTokenDays(Number(e.target.value))} className="rounded-lg border border-zinc-300 bg-transparent px-2 py-1.5 dark:border-zinc-700">{[1,7,30,90,365].map((days) => <option key={days} value={days}>{days} days</option>)}</select></label>
            <fieldset className="w-full rounded-lg border border-zinc-200 p-2 dark:border-zinc-800"><legend className="px-1 text-xs font-medium">Token provider access</legend><div className="flex flex-wrap gap-3">{ALL_PROVIDERS.map((p) => <label key={p} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={tokenProviders.includes(p)} onChange={(e) => setTokenProviders((prev) => e.target.checked ? [...prev,p] : prev.filter((v) => v !== p))} />{p}</label>)}</div><p className="mt-1 text-xs text-zinc-500">Select at least one provider. Endpoint permissions also apply.</p></fieldset>
            <fieldset className="w-full rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
              <legend className="px-1 text-xs font-medium">Agent permission profile</legend>
              {profileFields(newAllowedTools,setNewAllowedTools,newCallLimit,setNewCallLimit,
                tools.filter(t=>tokenProviders.includes(t.provider)&&(newTokenScope==='mcp:tools'||t.actionType==='read')||(newAllowedTools?.includes(t.name)??false)), creatingToken)}
            </fieldset>
            <button
              type="submit"
              disabled={!endpointReady || !toolsReady || creatingToken || savingProfile || revokingId !== null || !endpoint || !tokenProviders.length || !!revealedToken}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {creatingToken ? 'Creating…' : 'Create Token'}
            </button>
          </form>
        </div>

        {profile && (
          <form aria-label="Edit agent permission profile" onSubmit={e=>{e.preventDefault();void saveProfile();}} className="mt-5 space-y-4 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Edit agent policy: {profile.name}</h3>
              <button type="button" disabled={savingProfile} className="text-xs text-zinc-500 underline" onClick={()=>setProfile(null)}>Cancel</button>
            </div>
            {profileFields(profile.allowedTools,allowedTools=>setProfile(current=>current?{...current,allowedTools}:current),
              profile.maxCallsPerMinute,maxCallsPerMinute=>setProfile(current=>current?{...current,maxCallsPerMinute}:current),tools,savingProfile)}
            <button type="submit" disabled={savingProfile||!toolsReady||!tokensReady} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
              {savingProfile?'Saving…':'Save agent policy'}
            </button>
          </form>
        )}
        <div className="mt-4 overflow-x-auto" role="region" aria-label="Client access tokens" tabIndex={0}>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800">
              <tr>
                <th className="py-2 pr-4">Name</th>
                <th className="py-2 pr-4">Prefix</th>
                <th className="py-2 pr-4">Scopes</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 pr-4">Last Used</th>
                <th className="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {tokens.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-zinc-500">
                    {loadingTokens ? '—' : error && !tokens.length ? 'Token list unavailable.' : 'No MCP access tokens created yet.'}
                  </td>
                </tr>
              ) : (
                tokens.map((tok) => (
                  <tr key={tok.id}>
                    <td className="py-2.5 pr-4 font-medium">{tok.name}</td>
                    <td className="py-2.5 pr-4 font-mono text-zinc-500">{tok.tokenPrefix}...</td>
                    <td className="py-2.5 pr-4"><div className="font-mono">{tok.scopes.join(', ')}</div><div className="mt-1 text-zinc-500">{tok.allowedProviders.length ? tok.allowedProviders.join(', ') : 'All providers (legacy unrestricted)'}</div><div className="mt-1 text-zinc-500">{tok.allowedTools == null ? 'Inherits endpoint tools' : `${tok.allowedTools.length} selected tools`}{tok.maxCallsPerMinute != null ? ` · ${tok.maxCallsPerMinute}/min` : ''}</div><div className="mt-1 text-zinc-500">Expires: {tok.expiresAt ? new Date(tok.expiresAt).toLocaleDateString() : 'No expiry'}</div></td>
                    <td className="py-2.5 pr-4">
                      {tok.revokedAt ? (
                        <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-rose-600 dark:text-rose-400">
                          Revoked
                        </span>
                      ) : tok.expiresAt && new Date(tok.expiresAt).getTime() <= Date.now() ? (
                        <span className="rounded-full bg-zinc-500/15 px-2 py-0.5 text-zinc-600 dark:text-zinc-400">Expired</span>
                      ) : (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
                          Active
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 pr-4 text-zinc-500">
                      {tok.lastUsedAt ? new Date(tok.lastUsedAt).toLocaleString() : 'Never'}
                    </td>
                    <td className="py-2.5 text-right">
                      {!tok.revokedAt && (!tok.expiresAt || new Date(tok.expiresAt).getTime()>Date.now()) && (
                        <button type="button" disabled={!toolsReady||!tokensReady||savingProfile||creatingToken||revokingId!==null}
                          aria-label={`Edit agent policy ${tok.name}`} onClick={()=>setProfile({id:tok.id,name:tok.name,allowedTools:tok.allowedTools??null,maxCallsPerMinute:tok.maxCallsPerMinute??null})}
                          className="mr-1 rounded-md px-2 py-1 text-indigo-600 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-500/10">Edit policy</button>
                      )}
                      {!tok.revokedAt && (
                        <button
                          type="button"
                          aria-label={`Revoke token ${tok.name}`}
                          disabled={!tokensReady || revokingId !== null || creatingToken || savingProfile}
                          onClick={() => void revokeToken(tok.id)}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {revokingId === tok.id ? 'Revoking…' : 'Revoke'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="min-w-0 rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-indigo-500" />
            <h2 className="text-sm font-semibold">Tool Catalog &amp; Granular Permissions</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950">
              {(['all', 'read', 'write'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRiskFilter(r)}
                  className={`rounded-md px-2.5 py-1 capitalize ${
                    riskFilter === r
                      ? 'bg-white font-semibold text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-zinc-500'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <div className="relative">
              <Search className="absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search tool permissions"
                placeholder="Filter tools..."
                className="rounded-lg border border-zinc-300 bg-white py-1.5 pr-3 pl-8 text-xs dark:border-zinc-700 dark:bg-zinc-950"
              />
            </div>
            <select
              aria-label="Filter tool permissions by provider"
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value)}
              className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            >
              <option value="all">All providers</option>
              {ALL_PROVIDERS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto" role="region" aria-label="Tool permissions" tabIndex={0}>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800">
              <tr>
                <th className="py-2 pr-4">Tool</th>
                <th className="py-2 pr-4">Provider</th>
                <th className="py-2 pr-4">Risk</th>
                <th className="py-2 pr-4">Provider Ready</th>
                <th className="py-2 pr-4">Exposed via MCP</th>
                <th className="py-2">Require Approval</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {filteredTools.map((t) => (
                <tr key={t.name} className="hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40">
                  <td className="py-2.5 pr-4">
                    <div className="font-mono font-medium">{t.name}</div>
                    <div className="text-[11px] text-zinc-500">{t.title}</div>
                  </td>
                  <td className="py-2.5 pr-4 font-mono">{t.provider}</td>
                  <td className="py-2.5 pr-4">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        t.actionType === 'read'
                          ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                          : t.actionType === 'write'
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {t.actionType}
                    </span>
                  </td>
                  <td className="py-2.5 pr-4">
                    {t.connected && t.scopesSatisfied ? (
                      <span className="text-emerald-600 dark:text-emerald-400">Ready</span>
                    ) : (
                      <span className="text-zinc-400">
                        {t.connected ? 'Missing scope' : 'Disconnected'}
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 pr-4">
                    <ToggleSwitch
                      ariaLabel={`Enable ${t.name}`}
                      disabled={savingPolicy || !endpointReady || !toolsReady}
                      checked={t.enabled}
                      onChange={(checked) => void updateToolPolicy(t.name, { enabled: checked })}
                    />
                  </td>
                  <td className="py-2.5">
                    <ToggleSwitch
                      ariaLabel={`Require approval for ${t.name}`}
                      disabled={savingPolicy || !endpointReady || !toolsReady}
                      checked={t.requireApproval}
                      tone="amber"
                      onChange={(checked) =>
                        void updateToolPolicy(t.name, { requireApproval: checked })
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
