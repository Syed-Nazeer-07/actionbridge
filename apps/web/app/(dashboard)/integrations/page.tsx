'use client';

import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  KeyRound,
  Link2,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { ProviderBadge } from '@/components/ProviderIcon';
import { PageSkeleton } from '@/components/Skeleton';
import { useToast } from '@/components/ToastProvider';
import { ApiClientError, apiFetch } from '@/lib/api';

interface AuthMethodOption {
  method: 'oauth2' | 'github_app' | 'pat' | 'api_key' | 'bot_token';
  label: string;
  description: string;
  recommended?: boolean;
}

interface IntegrationItem {
  provider: string;
  displayName: string;
  description: string;
  docsUrl: string;
  supportsWebhooks: boolean;
  oauthConfig: {
    oauthConfigured: boolean;
    missingEnvVars: string[];
    supportedAuthMethods: AuthMethodOption[];
    defaultScopes: string[];
    optionalWriteScopes: string[];
  };
  connection: {
    id: string | null;
    status: string;
    authMethod: string | null;
    externalAccountId: string | null;
    externalAccountName: string | null;
    externalAccountEmail: string | null;
    scopes: string[];
    tokenExpiresAt: string | null;
    lastHealthCheckAt: string | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
  };
  toolsAvailableCount: number;
  toolsTotalCount: number;
  tools: Array<{
    name: string;
    title: string;
    actionType: string;
    available: boolean;
    missingScopes: string[];
  }>;
}

function IntegrationsContent() {
  const { toast } = useToast();
  const searchParams = useSearchParams();
  const connectedBanner = searchParams.get('connected');
  const errorBanner = searchParams.get('error');

  const [integrations, setIntegrations] = useState<IntegrationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<'all' | 'connected' | 'disconnected'>('all');
  const [query, setQuery] = useState('');
  const visible = integrations.filter((item) => (filter === 'all' || (filter === 'connected') === (item.connection.status === 'connected')) && [item.displayName, item.provider, item.description].some((value) => value.toLowerCase().includes(query.trim().toLowerCase())));
  const [actionError, setActionError] = useState<string | null>(errorBanner);
  const [actionMessage, setActionMessage] = useState<string | null>(
    connectedBanner ? `Successfully connected ${connectedBanner}.` : null
  );
  const [writeOptIn, setWriteOptIn] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [busyProvider, setBusyProvider] = useState<string | null>(null);

  const [tokenModal, setTokenModal] = useState<{
    provider: string;
    displayName: string;
    methods: AuthMethodOption[];
  } | null>(null);
  const [selectedTokenMethod, setSelectedTokenMethod] = useState<'pat' | 'bot_token' | 'api_key'>('pat');
  const [tokenInput, setTokenInput] = useState('');

  const loadIntegrations = async () => {
    const res = await apiFetch<{ integrations: IntegrationItem[] }>('/api/integrations');
    setIntegrations(res.integrations);
  };

  useEffect(() => {
    loadIntegrations().catch((err) => setActionError(err instanceof Error ? err.message : 'Unable to load integrations.')).finally(() => setLoading(false));
  }, []);

  const startOAuth = async (provider: string) => {
    setActionError(null);
    setActionMessage(null);
    setBusyProvider(provider);
    try {
      const res = await apiFetch<{ authorizeUrl: string }>(`/api/oauth/${provider}/start`, {
        method: 'POST',
        body: JSON.stringify({
          includeWriteScopes: Boolean(writeOptIn[provider]),
        }),
      });
      window.location.assign(res.authorizeUrl);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to start OAuth flow.';
      setActionError(msg);
      toast.error(msg);
      setBusyProvider(null);
    }
  };

  const openTokenModal = (item: IntegrationItem) => {
    const tokenMethods = item.oauthConfig.supportedAuthMethods.filter(
      (m) => m.method === 'pat' || m.method === 'bot_token' || m.method === 'api_key'
    );
    if (tokenMethods.length === 0) return;
    setSelectedTokenMethod(tokenMethods[0]!.method as 'pat' | 'bot_token' | 'api_key');
    setTokenInput('');
    setTokenModal({
      provider: item.provider,
      displayName: item.displayName,
      methods: tokenMethods,
    });
  };

  const submitTokenConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenModal) return;
    setActionError(null);
    setActionMessage(null);
    setBusyProvider(tokenModal.provider);
    try {
      await apiFetch(`/api/integrations/${tokenModal.provider}/connect-token`, {
        method: 'POST',
        body: JSON.stringify({
          authMethod: selectedTokenMethod,
          token: tokenInput,
        }),
      });
      const msg = `Connected ${tokenModal.displayName} after live credential verification.`;
      setTokenModal(null);
      setTokenInput('');
      setActionMessage(msg);
      toast.success(msg);
      await loadIntegrations();
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'Credential verification failed.';
      setActionError(msg);
      toast.error(msg);
    } finally {
      setBusyProvider(null);
    }
  };

  const runHealthCheck = async (provider: string) => {
    setActionError(null);
    setActionMessage(null);
    setBusyProvider(provider);
    try {
      const res = await apiFetch<{ health: { healthy: boolean; message: string; latencyMs: number } }>(
        `/api/integrations/${provider}/health`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      if (res.health.healthy) {
        const msg = `${provider}: ${res.health.message} (${res.health.latencyMs}ms)`;
        setActionMessage(msg);
        toast.success(msg);
      } else {
        const msg = `${provider}: ${res.health.message}`;
        setActionError(msg);
        toast.error(msg);
      }
      await loadIntegrations();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Health check failed.';
      setActionError(msg);
      toast.error(msg);
    } finally {
      setBusyProvider(null);
    }
  };

  const disconnectProvider = async (provider: string) => {
    if (!window.confirm('Disconnect ' + provider + '? Workflows and tools using this account may stop working.')) return;
    setActionError(null);
    setActionMessage(null);
    setBusyProvider(provider);
    try {
      await apiFetch(`/api/integrations/${provider}`, { method: 'DELETE' });
      const msg = `Disconnected ${provider} and erased stored credentials.`;
      setActionMessage(msg);
      toast.info(msg);
      await loadIntegrations();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Disconnect failed.';
      setActionError(msg);
      toast.error(msg);
    } finally {
      setBusyProvider(null);
    }
  };

  if (loading) {
    return <PageSkeleton rows={4} />;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Integrations</h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Connect third-party applications with OAuth 2.0 + PKCE or official provider tokens. All
          credentials are encrypted at rest with AES-256-GCM.
        </p>
      </div>

      {actionMessage && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{actionMessage}</span>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      <section className="ab-panel space-y-4 p-4">
        <div className="grid grid-cols-3 gap-3">
          {[{ label: 'Providers loaded', value: integrations.length }, { label: 'Connected', value: integrations.filter((item) => item.connection.status === 'connected').length }, { label: 'Available tools', value: integrations.reduce((sum, item) => sum + item.toolsAvailableCount, 0) }].map((metric) => <div key={metric.label} className="min-w-0 border-l-2 border-indigo-400 pl-3"><p className="text-xs text-zinc-500">{metric.label}</p><p className="mt-1 text-2xl font-semibold tabular-nums">{metric.value}</p></div>)}
        </div>
        <div className="flex flex-wrap gap-2">
          <input aria-label="Search integrations" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search providers…" className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700" />
          <select aria-label="Connection filter" value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)} className="rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700"><option value="all">All providers</option><option value="connected">Connected</option><option value="disconnected">Not connected</option></select>
          <button type="button" disabled={refreshing} onClick={async () => { setRefreshing(true); setActionError(null); try { await loadIntegrations(); } catch (err) { setActionError(err instanceof Error ? err.message : 'Unable to refresh integrations.'); } finally { setRefreshing(false); } }} className="rounded-lg border border-zinc-300 px-3 py-2 text-sm disabled:opacity-50 dark:border-zinc-700">{refreshing ? 'Refreshing…' : 'Refresh providers'}</button>
        </div>
      </section>
      {visible.length === 0 && <div className="ab-panel p-6 text-center text-sm text-zinc-500">{actionError ? 'Provider data unavailable. Refresh to retry.' : 'No providers match these filters.'}</div>}
      <div className="grid gap-5">
        {visible.map((item) => {
          const isConnected = item.connection.status === 'connected';
          const tokenMethods = item.oauthConfig.supportedAuthMethods.filter(
            (m) => m.method === 'pat' || m.method === 'bot_token' || m.method === 'api_key'
          );
          const isBusy = busyProvider === item.provider;
          const pct = item.toolsTotalCount
            ? Math.round((item.toolsAvailableCount / item.toolsTotalCount) * 100)
            : 0;

          return (
            <div
              key={item.provider}
              className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs transition-colors dark:border-zinc-800 dark:bg-[#111114]"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <ProviderBadge provider={item.provider} />
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold">{item.displayName}</h2>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          isConnected
                            ? 'bg-emerald-500/15 text-emerald-700 ring-1 ring-inset ring-emerald-500/20 dark:text-emerald-300'
                            : item.connection.status === 'error' ||
                                item.connection.status === 'needs_reauth'
                              ? 'bg-rose-500/15 text-rose-700 ring-1 ring-inset ring-rose-500/20 dark:text-rose-300'
                              : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                        }`}
                      >
                        {item.connection.status}
                      </span>
                      {item.connection.authMethod && (
                        <span className="rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                          {item.connection.authMethod}
                        </span>
                      )}
                      {item.supportsWebhooks && (
                        <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                          Webhooks
                        </span>
                      )}
                    </div>
                    <p className="mt-1 max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
                      {item.description}
                    </p>
                    {isConnected && (
                      <div className="mt-2 text-xs text-zinc-700 dark:text-zinc-300">
                        Account:{' '}
                        <span className="font-semibold">
                          {item.connection.externalAccountName ?? item.connection.externalAccountId}
                        </span>
                        {item.connection.lastHealthCheckAt && (
                          <span className="ml-3 text-zinc-500">
                            Checked {new Date(item.connection.lastHealthCheckAt).toLocaleString()}
                          </span>
                        )}
                      </div>
                    )}
                    {item.connection.lastErrorMessage && (
                      <div className="mt-2 rounded-lg bg-rose-50 px-3 py-1.5 text-xs text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
                        {item.connection.lastErrorMessage}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={item.docsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    API Docs <ExternalLink className="h-3 w-3" />
                  </a>

                  {isConnected && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => runHealthCheck(item.provider)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                      >
                        <Activity className="h-3.5 w-3.5" />
                        Test Connection
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => disconnectProvider(item.provider)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Disconnect
                      </button>
                    </>
                  )}

                  {tokenMethods.length > 0 && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => openTokenModal(item)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      Connect Token / Key
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => startOAuth(item.provider)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {isConnected ? (
                      <>
                        <RefreshCw className="h-3.5 w-3.5" /> Reconnect OAuth
                      </>
                    ) : (
                      <>
                        <Link2 className="h-3.5 w-3.5" /> Connect OAuth
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 pt-3.5 text-xs dark:border-zinc-800/80">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 w-16 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="font-medium text-zinc-600 dark:text-zinc-300">
                      {item.toolsAvailableCount}/{item.toolsTotalCount} tools ready
                    </span>
                  </div>

                  {item.oauthConfig.optionalWriteScopes.length > 0 && (
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-zinc-600 dark:text-zinc-400">
                      <input
                        type="checkbox"
                        checked={Boolean(writeOptIn[item.provider])}
                        onChange={(e) =>
                          setWriteOptIn((prev) => ({
                            ...prev,
                            [item.provider]: e.target.checked,
                          }))
                        }
                        className="rounded border-zinc-300"
                      />
                      Include optional write scopes on OAuth
                    </label>
                  )}

                  {!item.oauthConfig.oauthConfigured && (
                    <span className="rounded-md bg-amber-50 px-2 py-0.5 font-mono text-[11px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                      OAuth env missing: {item.oauthConfig.missingEnvVars.join(', ')}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setExpandedTools((prev) => ({
                      ...prev,
                      [item.provider]: !prev[item.provider],
                    }))
                  }
                  className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  {expandedTools[item.provider] ? (
                    <>
                      Hide capabilities <ChevronUp className="h-3.5 w-3.5" />
                    </>
                  ) : (
                    <>
                      Inspect capabilities &amp; scopes <ChevronDown className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              </div>

              {item.connection.scopes.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {item.connection.scopes.map((s) => (
                    <span
                      key={s}
                      className="rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-[11px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                    >
                      {s}
                    </span>
                  ))}
                </div>
              )}

              {expandedTools[item.provider] && (
                <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {item.tools.map((t) => (
                    <div
                      key={t.name}
                      className="rounded-xl border border-zinc-100 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950/70"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono font-medium">{t.name}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            t.available
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                          }`}
                        >
                          {t.available ? 'READY' : 'BLOCKED'}
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                        {t.actionType} · {t.title}
                      </div>
                      {!t.available && t.missingScopes.length > 0 && (
                        <div className="mt-1 font-mono text-[10px] text-amber-700 dark:text-amber-300">
                          Requires: {t.missingScopes.join(', ')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {tokenModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 px-4 backdrop-blur-xs"
          onClick={() => setTokenModal(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl dark:border-zinc-800 dark:bg-[#111114]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <ProviderBadge provider={tokenModal.provider} size="sm" />
              <div>
                <h3 className="text-base font-semibold">Connect {tokenModal.displayName}</h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Verified live before AES-256-GCM encryption
                </p>
              </div>
            </div>

            <form onSubmit={submitTokenConnect} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-medium">Authentication Method</label>
                <select
                  value={selectedTokenMethod}
                  onChange={(e) =>
                    setSelectedTokenMethod(e.target.value as 'pat' | 'bot_token' | 'api_key')
                  }
                  className="mt-1.5 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                >
                  {tokenModal.methods.map((m) => (
                    <option key={m.method} value={m.method}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {tokenModal.methods.find((m) => m.method === selectedTokenMethod)?.description}
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium">Official Token / API Key</label>
                <input
                  type="password"
                  required
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Paste credential..."
                  className="mt-1.5 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-950"
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setTokenModal(null)}
                  className="rounded-lg border border-zinc-300 px-4 py-2 text-xs font-medium dark:border-zinc-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyProvider !== null}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {busyProvider ? 'Verifying...' : 'Verify & Connect'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function IntegrationsPage() {
  return (
    <Suspense fallback={null}>
      <IntegrationsContent />
    </Suspense>
  );
}
