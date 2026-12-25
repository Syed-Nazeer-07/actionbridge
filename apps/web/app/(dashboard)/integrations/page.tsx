'use client';

import { ExternalLink } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useConfirm } from '@/components/app/ConfirmProvider';
import { CustomServers } from '@/components/app/CustomServers';
import { Modal } from '@/components/app/Modal';
import { AppIcon, PageHeader, Tag } from '@/components/app/ui';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { useToast } from '@/components/ToastProvider';
import { ApiClientError, apiFetch } from '@/lib/api';
import { providerCategory, providerName } from '@/lib/provider-directory';

// Pages where a token is created. Other apps link to their own API documentation.
const TOKEN_PAGES: Record<string, string> = {
  github: 'https://github.com/settings/personal-access-tokens/new',
  slack: 'https://api.slack.com/apps',
  discord: 'https://discord.com/developers/applications',
  telegram: 'https://t.me/BotFather',
};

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
  const confirm = useConfirm();
  const searchParams = useSearchParams();
  const connectedBanner = searchParams.get('connected');
  const errorBanner = searchParams.get('error');

  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<IntegrationItem[]>('integrations');
  const [integrations, setIntegrations] = useState(() => snapshot ?? []);
  const [loading, setLoading] = useState(() => !snapshot);
  const [refreshing, setRefreshing] = useState(() => Boolean(snapshot));
  const [loadFailed, setLoadFailed] = useState(false);
  const operation = useRef(false);
  const [filter, setFilter] = useState<'all' | 'connected' | 'disconnected'>('all');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const visible = integrations.filter((item) => (category === 'all' || providerCategory(item.provider) === category) && (filter === 'all' || (filter === 'connected') === (item.connection.status === 'connected')) && [item.displayName,item.provider,item.description,providerCategory(item.provider)].some(value=>value.toLowerCase().includes(query.trim().toLowerCase()))).sort((a,b)=>Number(b.connection.status==='connected')-Number(a.connection.status==='connected'));
  const [actionError, setActionError] = useState<string | null>(errorBanner);
  const [actionMessage, setActionMessage] = useState<string | null>(
    connectedBanner ? `Successfully connected ${connectedBanner}.` : null
  );
  const [writeOptIn, setWriteOptIn] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  // The app whose panel is open. Links such as /integrations?app=github open it directly.
  const [openApp, setOpenApp] = useState<string | null>(searchParams.get('app'));
  const [busyProvider, setBusyProvider] = useState<string | null>(null);

  const [selectedTokenMethod, setSelectedTokenMethod] = useState<'pat' | 'bot_token' | 'api_key'>('pat');
  const [tokenInput, setTokenInput] = useState('');
  const [tokenError, setTokenError] = useState<string | null>(null);
  const closePanel = () => {
    if (operation.current) return;
    // Nothing typed into the credential box survives closing the panel.
    setTokenInput('');
    setTokenError(null);
    setOpenApp(null);
  };
  const beginOperation = (provider: string) => {
    if (operation.current) return false;
    operation.current = true;
    setBusyProvider(provider);
    return true;
  };
  const endOperation = () => { operation.current = false; setBusyProvider(null); };

  const loadIntegrations = async () => {
    const res = await apiFetch<{ integrations: IntegrationItem[] }>('/api/integrations');
    setIntegrations(res.integrations);
    saveSnapshot(res.integrations);
    setLoadFailed(false);
  };

  useEffect(() => {
    loadIntegrations().catch((err) => { setLoadFailed(true); setActionError(err instanceof Error ? err.message : 'Unable to load integrations.'); }).finally(() => { setLoading(false); setRefreshing(false); });
  }, []);

  const startOAuth = async (provider: string) => {
    if (!integrations.find(item => item.provider === provider)?.oauthConfig.oauthConfigured || !beginOperation(provider)) return;
    setActionError(null);
    setActionMessage(null);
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
      endOperation();
    }
  };

  const tokenMethodsOf = (item: IntegrationItem) => item.oauthConfig.supportedAuthMethods.filter(
    (m) => m.method === 'pat' || m.method === 'bot_token' || m.method === 'api_key'
  );
  const openPanel = (item: IntegrationItem) => {
    if (operation.current) return;
    setTokenError(null);
    setTokenInput('');
    const first = tokenMethodsOf(item)[0];
    if (first) setSelectedTokenMethod(first.method as 'pat' | 'bot_token' | 'api_key');
    setOpenApp(item.provider);
  };

  const submitTokenConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = integrations.find((item) => item.provider === openApp);
    if (!target || !tokenInput.trim()) return;
    const methods = tokenMethodsOf(target);
    const authMethod = methods.some((m) => m.method === selectedTokenMethod) ? selectedTokenMethod : methods[0]?.method;
    if (!authMethod || !beginOperation(target.provider)) return;
    setTokenError(null);
    setActionError(null);
    setActionMessage(null);
    try {
      await apiFetch(`/api/integrations/${target.provider}/connect-token`, {
        method: 'POST',
        body: JSON.stringify({
          authMethod,
          token: tokenInput,
        }),
      });
      const msg = `Connected ${target.displayName} after live credential verification.`;
      setTokenInput('');
      setActionMessage(msg);
      toast.success(msg);
      await loadIntegrations();
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'Credential verification failed.';
      setTokenError(msg);
      setActionError(msg);
      toast.error(msg);
    } finally {
      endOperation();
    }
  };

  const runHealthCheck = async (provider: string) => {
    if (!beginOperation(provider)) return;
    setActionError(null);
    setActionMessage(null);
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
      endOperation();
    }
  };

  const disconnectProvider = async (provider: string) => {
    if (operation.current) return;
    const name = providerName(provider);
    if (!(await confirm({ title: `Disconnect ${name}?`, body: 'Workflows and tools using this account may stop working.', action: 'Disconnect', cancel: 'Keep it', danger: true }))) return;
    if (!beginOperation(provider)) return;
    setActionError(null);
    setActionMessage(null);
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
      endOperation();
    }
  };

  const refreshProviders = async () => {
    if (operation.current) return;
    operation.current = true;
    setRefreshing(true);
    setActionError(null);
    try { await loadIntegrations(); }
    catch (err) { setLoadFailed(true); setActionError(err instanceof Error ? err.message : 'Unable to refresh integrations.'); }
    finally { operation.current = false; setRefreshing(false); }
  };


  const connected = visible.filter((item) => item.connection.status === 'connected');
  const others = visible.filter((item) => item.connection.status !== 'connected');
  const open = integrations.find((item) => item.provider === openApp) ?? null;
  const disabled = busyProvider !== null || refreshing;

  const stateOf = (item: IntegrationItem) => {
    const supportsOAuth = item.oauthConfig.supportedAuthMethods.some((m) => m.method === 'oauth2' || m.method === 'github_app');
    const isConnected = item.connection.status === 'connected';
    const needsSetup = supportsOAuth && !item.oauthConfig.oauthConfigured && tokenMethodsOf(item).length === 0;
    const label = isConnected ? 'Connected' : needsSetup ? 'Setup required'
      : item.connection.status === 'disconnected' ? 'Not connected' : item.connection.status.replaceAll('_', ' ');
    return { supportsOAuth, isConnected, needsSetup, label, tone: isConnected ? 'ok' as const : item.connection.status === 'disconnected' ? undefined : 'wait' as const };
  };

  const card = (item: IntegrationItem) => {
    const { isConnected, needsSetup, label, tone } = stateOf(item);
    return (
      <article key={item.provider} aria-label={item.displayName} aria-busy={busyProvider === item.provider} className="ws-card ws-app">
        <AppIcon provider={item.provider} size={36} />
        <div className="ws-grow">
          <h3>{item.displayName}</h3>
          <p className="ws-muted ws-small">{item.toolsTotalCount} action{item.toolsTotalCount === 1 ? '' : 's'}{isConnected ? `, ${item.toolsAvailableCount} ready` : ''}</p>
          {label !== 'Not connected' && <Tag tone={tone}>{label}</Tag>}
        </div>
        <button type="button" className={'ws-btn ws-btn-sm' + (isConnected ? '' : ' ws-btn-link')} onClick={() => openPanel(item)}>
          {isConnected ? 'Manage' : needsSetup ? 'Details' : 'Connect'}<span className="sr-only"> {item.displayName}</span>
        </button>
      </article>
    );
  };

  const panel = (item: IntegrationItem) => {
    const { supportsOAuth, isConnected, needsSetup, label, tone } = stateOf(item);
    const methods = tokenMethodsOf(item);
    const method = methods.find((m) => m.method === selectedTokenMethod) ?? methods[0];
    const oauthReady = item.oauthConfig.oauthConfigured;
    return (
      <Modal variant="drawer" label={`${isConnected ? 'Manage' : 'Connect'} ${item.displayName}`} onClose={closePanel}>
        <div className="ws-stack">
          <div className="ws-between">
            <div className="flex items-center gap-3"><AppIcon provider={item.provider} size={38} /><div><h2>{item.displayName}</h2><Tag tone={tone}>{label}</Tag></div></div>
            <button type="button" className="ws-btn ws-btn-sm" disabled={busyProvider !== null} onClick={closePanel}>Close</button>
          </div>
          <p className="ws-muted">{item.description}</p>
          {actionError && <p role="alert" className="ws-notice" data-tone="deny">{actionError}</p>}
          {actionMessage && <p role="status" className="ws-notice" data-tone="ok">{actionMessage}</p>}
          {isConnected && <p className="ws-small">Account: <strong className="ws-break">{item.connection.externalAccountName ?? item.connection.externalAccountId}</strong>{item.connection.lastHealthCheckAt && <span className="block ws-muted">Checked {new Date(item.connection.lastHealthCheckAt).toLocaleString()}</span>}</p>}
          {item.connection.lastErrorMessage && <p role="alert" className="ws-notice" data-tone="deny">{item.connection.lastErrorMessage}</p>}
          {needsSetup && <p className="ws-notice">Sign-in is not set up on this server yet. The workspace operator needs to add OAuth credentials before you can connect.</p>}

          {isConnected && (
            <div className="ws-row">
              <button type="button" className="ws-btn ws-btn-sm" disabled={disabled} onClick={() => runHealthCheck(item.provider)}>Test connection</button>
              <button type="button" className="ws-btn ws-btn-sm ws-btn-bad" disabled={disabled} onClick={() => void disconnectProvider(item.provider)}>Disconnect</button>
            </div>
          )}

          {supportsOAuth && (oauthReady || methods.length === 0) && (
            <div className="ws-stack !gap-2">
              {oauthReady && item.oauthConfig.optionalWriteScopes.length > 0 && <label className="ws-check"><input type="checkbox" disabled={disabled} checked={Boolean(writeOptIn[item.provider])} onChange={(e) => setWriteOptIn((prev) => ({ ...prev, [item.provider]: e.target.checked }))} />{item.provider === 'gmail' ? 'Also allow sending email' : 'Include optional write permissions'}</label>}
              <button type="button" className="ws-btn ws-btn-pri" disabled={disabled || !oauthReady} onClick={() => startOAuth(item.provider)}>{!oauthReady ? 'OAuth unavailable' : isConnected ? 'Reconnect with sign-in' : `Sign in with ${item.displayName}`}</button>
            </div>
          )}

          {methods.length > 0 && (
            <form onSubmit={submitTokenConnect} className="ws-stack border-t border-[var(--ab-border)] pt-4">
              <h3>{isConnected ? 'Replace the token or key' : supportsOAuth && oauthReady ? 'Or paste a token' : 'Paste a token or key'}</h3>
              <label className="ws-field">Authentication Method
                <select className="ws-input" disabled={busyProvider !== null} value={method?.method} onChange={(e) => setSelectedTokenMethod(e.target.value as 'pat' | 'bot_token' | 'api_key')}>
                  {methods.map((m) => <option key={m.method} value={m.method}>{m.label}</option>)}
                </select>
              </label>
              <p className="ws-muted ws-small">{method?.description}</p>
              <a className="ws-link ws-small inline-flex items-center gap-1" href={TOKEN_PAGES[item.provider] ?? item.docsUrl} target="_blank" rel="noreferrer">{TOKEN_PAGES[item.provider] ? `Create one at ${item.displayName}` : `How to get one: ${item.displayName} API docs`}<ExternalLink size={12} aria-hidden="true" /></a>
              <label className="ws-field">Official Token / API Key
                <input className="ws-input" type="password" autoComplete="off" spellCheck={false} required disabled={busyProvider !== null} value={tokenInput} onChange={(e) => setTokenInput(e.target.value)} placeholder="Paste it here" />
              </label>
              {tokenError && <p role="alert" className="ws-notice" data-tone="deny">{tokenError}</p>}
              <div className="ws-row">
                <button type="submit" className="ws-btn ws-btn-pri" disabled={busyProvider !== null || !tokenInput.trim()}>{busyProvider ? 'Verifying...' : 'Verify & Connect'}</button>
                <button type="button" className="ws-btn" disabled={busyProvider !== null} onClick={closePanel}>Cancel</button>
              </div>
              <p className="ws-muted ws-small">Checked with {item.displayName} first, then stored encrypted. It is never shown again.</p>
            </form>
          )}

          <div className="border-t border-[var(--ab-border)] pt-4 ws-stack !gap-2">
            <div className="ws-between">
              <h3>What it can do</h3>
              <button type="button" className="ws-btn ws-btn-sm" aria-expanded={Boolean(expandedTools[item.provider])} aria-controls={'capabilities-' + item.provider} onClick={() => setExpandedTools((prev) => ({ ...prev, [item.provider]: !prev[item.provider] }))}>{expandedTools[item.provider] ? 'Hide capabilities' : 'Inspect capabilities & scopes'}</button>
            </div>
            {expandedTools[item.provider] && (
              <div id={'capabilities-' + item.provider} className="ws-stack !gap-2">
                {item.connection.scopes.length > 0 && <div className="ws-chips">{item.connection.scopes.map((scope) => <code key={scope} className="ws-tag">{scope}</code>)}</div>}
                {item.tools.map((t) => (
                  <div key={t.name} className="border-t border-[var(--ab-border)] pt-2">
                    <div className="ws-between"><span>{t.title}</span><Tag tone={t.actionType === 'read' ? undefined : 'wait'}>{t.actionType === 'read' ? 'reads' : t.actionType === 'write' ? 'writes' : 'deletes'}</Tag></div>
                    <div className="ws-between ws-small ws-muted"><code className="ws-break">{t.name}</code><span>{t.available ? 'Ready' : 'Not ready'}</span></div>
                    {!t.available && t.missingScopes.length > 0 && <div className="ws-small ws-muted ws-break">Requires: {t.missingScopes.join(', ')}</div>}
                  </div>
                ))}
              </div>
            )}
            <a className="ws-link ws-small inline-flex items-center gap-1" href={item.docsUrl} target="_blank" rel="noreferrer">API Docs <ExternalLink size={12} aria-hidden="true" /></a>
          </div>
        </div>
      </Modal>
    );
  };

  return (
    <div className="ws-page">
      <PageHeader title="Apps" intro="Connect an app once. Every client and automation can use it, within your rules.">
        <button type="button" className="ws-btn" disabled={refreshing || busyProvider !== null} onClick={() => void refreshProviders()}>{refreshing ? 'Refreshing…' : 'Refresh providers'}</button>
      </PageHeader>

      {!open && actionMessage && <p role="status" className="ws-notice" data-tone="ok">{actionMessage}</p>}
      {!open && actionError && <p role="alert" className="ws-notice" data-tone="deny">{actionError}</p>}
      {loadFailed && <p role="status" className="ws-notice">{integrations.length ? 'Showing last loaded app data. Refresh to retry.' : 'App data unavailable. Refresh to retry.'}</p>}

      <div className="ws-row">
        <input className="ws-input ws-grow !w-auto" type="search" aria-label="Search apps" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search apps" />
        <select className="ws-input !w-auto" aria-label="Connection filter" value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}><option value="all">All apps and states</option><option value="connected">Connected</option><option value="disconnected">Not connected</option></select>
        <div className="ws-seg" role="group" aria-label="App category">
          {['all', 'Development', 'Communication', 'Productivity', 'Media'].map((value) => <button key={value} type="button" aria-pressed={category === value} onClick={() => setCategory(value)}>{value === 'all' ? 'All apps' : value}</button>)}
        </div>
      </div>

      {loading && <div className="ws-card ws-empty" role="status"><p>Loading apps…</p></div>}
      {!loading && visible.length === 0 && (
        <div className="ws-card ws-empty">
          <p>{loadFailed && !integrations.length ? 'App data unavailable. Refresh to retry.' : 'No apps match these filters.'}</p>
          {integrations.length > 0 && <button type="button" className="ws-btn" onClick={() => { setQuery(''); setFilter('all'); setCategory('all'); }}>Clear filters</button>}
        </div>
      )}
      {connected.length > 0 && <><h2>Connected</h2><div className="ws-apps">{connected.map(card)}</div></>}
      <CustomServers />
      {others.length > 0 && <><h2>{connected.length ? 'Add more' : 'Available'}</h2><div className="ws-apps">{others.map(card)}</div></>}

      {open && panel(open)}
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
