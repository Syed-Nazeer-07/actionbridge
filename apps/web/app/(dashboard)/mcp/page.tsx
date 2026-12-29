'use client';

import { Check, Copy, Play, RefreshCcw, ShieldCheck, Terminal } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useConfirm } from '@/components/app/ConfirmProvider';
import {
  DiagnosticsPanel,
  OnboardingProgressSteps,
  TokenLifecycleBanner,
  type DiagnosticsReport,
  type OnboardingSummary,
} from '@/components/app/McpConnectivityPanels';
import {
  PermissionProfilePicker,
  PermissionSimulatorPanel,
  type PermissionProfilePreset,
} from '@/components/app/PermissionProfilesAndSimulator';
import { AppIcon, PageHeader, Tag, actionLabel, ago } from '@/components/app/ui';
import { useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { useToast } from '@/components/ToastProvider';
import { ToggleSwitch } from '@/components/ToggleSwitch';
import { ApiClientError, apiFetch } from '@/lib/api';
import {
  CLIENT_NAMES,
  CLIENT_OSES,
  CLIENT_OS_LABELS,
  clientSetup,
  detectClientOs,
  type ClientName,
  type ClientOs,
} from '@/lib/client-setup';
import { useCustomServers } from '@/lib/custom-servers';
import { PROVIDERS, providerName } from '@/lib/provider-directory';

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

interface ReadTestResult {
  ok: true;
  toolName: string;
  provider: string;
  durationMs: number;
  preview: unknown;
}

const BUILT_IN: string[] = PROVIDERS.map((p) => p.id);
const EXPIRING_TOKEN_WINDOW_MS = 72 * 3600_000;

export default function McpServerPage() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const { servers, reload: reloadServers } = useCustomServers();
  const allProviders = [...BUILT_IN, ...servers.map((server) => server.id)];
  const appName = (id: string) => servers.find((server) => server.id === id)?.name ?? providerName(id);
  const changedTools = new Set(servers.flatMap((server) => server.tools.filter((tool) => tool.changed).map((tool) => tool.name)));

  const [cachedEndpoint, saveEndpoint] = useWorkspaceSnapshot<EndpointInfo | null>('mcp-endpoint');
  const [cachedTokens, saveTokens] = useWorkspaceSnapshot<McpToken[]>('mcp-tokens');
  const [cachedTools, saveTools] = useWorkspaceSnapshot<McpToolPolicy[]>('mcp-tools');
  const [cachedOnboarding, saveOnboarding] = useWorkspaceSnapshot<OnboardingSummary | null>('mcp-onboarding');

  const [endpoint, setEndpoint] = useState(() => cachedEndpoint ?? null);
  const [tokens, setTokens] = useState(() => cachedTokens ?? []);
  const [tools, setTools] = useState(() => cachedTools ?? []);
  const [onboarding, setOnboarding] = useState<OnboardingSummary | null>(() => cachedOnboarding ?? null);

  const [endpointReady, setEndpointReady] = useState(false);
  const [tokensReady, setTokensReady] = useState(false);
  const [toolsReady, setToolsReady] = useState(false);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsReport | null>(null);
  const [search, setSearch] = useState('');
  const [providerFilter, setProviderFilter] = useState('all');
  const [riskFilter, setRiskFilter] = useState<'all' | 'read' | 'write'>('all');
  const [client, setClient] = useState<ClientName>('Claude Code');
  const [os, setOs] = useState<ClientOs>('macos');
  // The newest token, watched until an AI client actually authenticates with it.
  const [watching, setWatching] = useState<string | null>(null);
  const [checkingConnection, setCheckingConnection] = useState(false);
  const [showGuides, setShowGuides] = useState(false);

  const [newTokenName, setNewTokenName] = useState('');
  const [newTokenScope, setNewTokenScope] = useState<'mcp:tools' | 'mcp:read'>('mcp:read');
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [tokenDays, setTokenDays] = useState(30);
  const [tokenProviders, setTokenProviders] = useState<string[]>([...BUILT_IN]);
  const [newAllowedTools, setNewAllowedTools] = useState<string[] | null>(null);
  const [newCallLimit, setNewCallLimit] = useState<number | null>(60);
  const [profile, setProfile] = useState<{ id: string; name: string; allowedTools: string[] | null; maxCallsPerMinute: number | null } | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const tokenMutation = useRef(false);
  const policyMutation = useRef(false);
  const tokenNameInputRef = useRef<HTMLInputElement>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [creatingToken, setCreatingToken] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [agentId, setAgentId] = useState('');
  const [checking, setChecking] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [loadingTokens, setLoadingTokens] = useState(cachedTokens === undefined);

  const [selectedTestTool, setSelectedTestTool] = useState('');
  const [runningTestRead, setRunningTestRead] = useState(false);
  const [testReadResult, setTestReadResult] = useState<ReadTestResult | null>(null);
  const [testReadError, setTestReadError] = useState<string | null>(null);

  const [profiles, setProfiles] = useState<PermissionProfilePreset[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [simulatorSubject, setSimulatorSubject] = useState('profile:coding_assistant');
  const [simulatorRunSignal, setSimulatorRunSignal] = useState(0);
  const simulatorRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setOs(detectClientOs());
  }, []);

  // "All apps" on a new token includes your own servers. Their actions still start blocked.
  const serverIds = servers.map((server) => server.id).join(',');
  useEffect(() => {
    if (serverIds) setTokenProviders((chosen) => [...new Set([...chosen, ...serverIds.split(',')])]);
  }, [serverIds]);

  const loadTokens = useCallback(
    async (signal?: AbortSignal) => {
      const result = await apiFetch<{ tokens: McpToken[] }>('/api/mcp/tokens', { signal });
      if (signal?.aborted) return;
      setTokens(result.tokens);
      saveTokens(result.tokens);
      setTokensReady(true);
      setLoadingTokens(false);
    },
    [saveTokens]
  );

  const loadOnboarding = useCallback(
    async (signal?: AbortSignal) => {
      const result = await apiFetch<OnboardingSummary>('/api/mcp/onboarding', { signal });
      if (signal?.aborted) return;
      setOnboarding(result);
      saveOnboarding(result);
    },
    [saveOnboarding]
  );

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const failed = (area: string, err: unknown) => {
      if (!signal.aborted) setError(`Could not load ${area}. ${err instanceof Error ? err.message : ''}`);
    };
    void apiFetch<{ endpoints: EndpointInfo[] }>('/api/mcp/endpoints', { signal })
      .then(({ endpoints }) => {
        if (signal.aborted) return;
        const next = endpoints[0] ?? null;
        setEndpoint(next);
        saveEndpoint(next);
        setEndpointReady(true);
      })
      .catch((err) => failed('endpoint settings', err));
    void loadTokens(signal).catch((err) => {
      if (!signal.aborted) setLoadingTokens(false);
      failed('access tokens', err);
    });
    void apiFetch<{ tools: McpToolPolicy[] }>('/api/mcp/tools', { signal })
      .then(({ tools }) => {
        if (signal.aborted) return;
        setTools(tools);
        saveTools(tools);
        setToolsReady(true);
      })
      .catch((err) => failed('tool permissions', err));
    void apiFetch<{ profiles: PermissionProfilePreset[] }>('/api/mcp/profiles', { signal })
      .then(({ profiles: nextProfiles }) => {
        if (signal.aborted) return;
        setProfiles(nextProfiles);
      })
      .catch(() => undefined);
    void loadOnboarding(signal).catch(() => undefined);
    return () => controller.abort();
  }, [loadOnboarding, loadTokens, retry, saveEndpoint, saveTools]);

  useEffect(() => {
    if (!onboarding?.recommendedReadTools.length) {
      setSelectedTestTool('');
      return;
    }
    setSelectedTestTool((current) =>
      onboarding.recommendedReadTools.some((item) => item.name === current)
        ? current
        : onboarding.recommendedReadTools[0]!.name
    );
  }, [onboarding?.recommendedReadTools]);

  const watched = tokens.find((token) => token.id === watching);
  const firstCall = watched?.lastUsedAt ?? null;
  const activeTokensCount = tokens.filter((t) => !t.revokedAt && (!t.expiresAt || Date.parse(t.expiresAt) > Date.now())).length;
  const connectedTokensCount = tokens.filter(
    (t) => !t.revokedAt && (!t.expiresAt || Date.parse(t.expiresAt) > Date.now()) && Boolean(t.lastUsedAt)
  ).length;
  const shouldPollConnection = Boolean((watching && !firstCall) || (activeTokensCount > 0 && connectedTokensCount === 0));

  useEffect(() => {
    if (!shouldPollConnection) return;
    let checks = 0;
    const timer = window.setInterval(() => {
      if (++checks > 120) {
        window.clearInterval(timer);
        return;
      }
      if (!document.hidden) {
        void Promise.all([loadTokens(), loadOnboarding()]).catch(() => undefined);
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [loadOnboarding, loadTokens, shouldPollConnection]);

  const refreshConnectionStatus = async () => {
    if (checkingConnection) return;
    setCheckingConnection(true);
    try {
      await Promise.all([loadTokens(), loadOnboarding()]);
      toast.success('Connection status refreshed.');
    } catch {
      toast.error('Could not check connection status.');
    } finally {
      setCheckingConnection(false);
    }
  };

  const focusRotationForm = (suggestedName?: string) => {
    setRevealedToken(null);
    if (suggestedName) setNewTokenName(suggestedName);
    setShowGuides(true);
    tokenNameInputRef.current?.focus();
    tokenNameInputRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  };

  const applyProfilePreset = (preset: PermissionProfilePreset) => {
    setSelectedProfileId(preset.id);
    setNewTokenScope(preset.scopes.includes('mcp:tools') ? 'mcp:tools' : 'mcp:read');
    setTokenProviders([...preset.allowedProviders]);
    setNewAllowedTools(preset.allowedTools === null ? null : [...preset.allowedTools]);
    setNewCallLimit(preset.maxCallsPerMinute);
  };

  const openSimulatorFor = (subject: string) => {
    setSimulatorSubject(subject);
    setSimulatorRunSignal((count) => count + 1);
    simulatorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success('Copied to clipboard.');
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      toast.error('Clipboard unavailable. Select and copy the text manually.');
    }
  };

  const toggleEndpointSetting = async (patch: Partial<EndpointInfo>) => {
    if (!endpoint || !endpointReady || policyMutation.current) return;
    if (
      patch.requireApprovalForWrites === false &&
      !(await confirm({
        title: 'Stop asking before writes?',
        body: 'Allow writes without the endpoint-wide approval requirement? Individual tool approval policies still apply.',
        action: 'Stop asking',
        danger: true,
      }))
    ) {
      return;
    }
    if (policyMutation.current) return;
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
      void loadOnboarding().catch(() => undefined);
      toast.success('Endpoint settings updated.');
    } catch (err) {
      setEndpoint(prevEndpoint);
      const msg = err instanceof ApiClientError ? err.message : 'Failed to update endpoint.';
      setError(msg);
      toast.error(msg);
    } finally {
      policyMutation.current = false;
      setSavingPolicy(false);
    }
  };

  const toggleProviderAccess = async (provider: string) => {
    if (!endpoint) return;
    const current = new Set(endpoint.allowedProviders.length ? endpoint.allowedProviders : allProviders);
    if (current.has(provider)) current.delete(provider);
    else current.add(provider);
    if (current.size === 0) {
      toast.error('Disable the endpoint to block all providers. An empty list means unrestricted access.');
      return;
    }
    await toggleEndpointSetting({ allowedProviders: Array.from(current) });
  };

  const createToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTokenName.trim() || !endpoint || !endpointReady || tokenMutation.current || !tokenProviders.length || revealedToken) return;
    tokenMutation.current = true;
    setCreatingToken(true);
    setError(null);
    try {
      const res = await apiFetch<{ plainToken: string; token?: { id: string } }>('/api/mcp/tokens', {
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
      setWatching(res.token?.id ?? null);
      setDiagnostics(null);
      setNewTokenName('');
      toast.success('MCP access token created. Copy it now—it will not be shown again.');
      await Promise.all([
        loadTokens().catch(() => setError('Could not refresh access tokens.')),
        loadOnboarding().catch(() => undefined),
      ]);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Failed to create token.';
      setError(msg);
      toast.error(msg);
    } finally {
      tokenMutation.current = false;
      setCreatingToken(false);
    }
  };

  const saveProfile = async () => {
    if (!profile || tokenMutation.current || !tokensReady || !toolsReady) return;
    tokenMutation.current = true;
    setSavingProfile(true);
    setError(null);
    try {
      await apiFetch(`/api/mcp/tokens/${profile.id}/profile`, {
        method: 'PATCH',
        body: JSON.stringify({ allowedTools: profile.allowedTools, maxCallsPerMinute: profile.maxCallsPerMinute }),
      });
      setTokens((current) =>
        current.map((tok) =>
          tok.id === profile.id ? { ...tok, allowedTools: profile.allowedTools, maxCallsPerMinute: profile.maxCallsPerMinute } : tok
        )
      );
      setProfile(null);
      toast.success('Agent credential policy updated.');
      await loadTokens().catch(() => setError('Could not refresh access tokens.'));
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Could not save profile.';
      setError(msg);
      toast.error(msg);
    } finally {
      tokenMutation.current = false;
      setSavingProfile(false);
    }
  };

  const revokeToken = async (id: string) => {
    const token = tokens.find((item) => item.id === id && !item.revokedAt);
    if (!token || !tokensReady || tokenMutation.current) return;
    if (
      !(await confirm({
        title: `Revoke ${token.name}?`,
        body: `Revoke the token “${token.name}”? Clients using it will lose access.`,
        action: 'Revoke',
        cancel: 'Keep it',
        danger: true,
      }))
    ) {
      return;
    }
    if (tokenMutation.current) return;
    tokenMutation.current = true;
    setRevokingId(id);
    setError(null);
    try {
      await apiFetch(`/api/mcp/tokens/${id}`, { method: 'DELETE' });
      setTokens((current) => current.map((item) => (item.id === id ? { ...item, revokedAt: new Date().toISOString() } : item)));
      setDiagnostics(null);
      toast.info('MCP token revoked immediately.');
      await Promise.all([
        loadTokens().catch(() => setError('Could not refresh access tokens.')),
        loadOnboarding().catch(() => undefined),
      ]);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Failed to revoke token.';
      setError(msg);
      toast.error(msg);
    } finally {
      tokenMutation.current = false;
      setRevokingId(null);
    }
  };

  const updateToolPolicy = async (toolName: string, patch: { enabled?: boolean; requireApproval?: boolean }) => {
    if (!endpointReady || !toolsReady || policyMutation.current) return;
    const current = tools.find((tool) => tool.name === toolName);
    if (
      patch.requireApproval === false &&
      current?.requireApproval &&
      !(await confirm({
        title: 'Allow without asking?',
        body: 'Remove this tool-specific approval requirement? Endpoint-wide rules still apply.',
        action: 'Allow',
        danger: true,
      }))
    ) {
      return;
    }
    if (policyMutation.current) return;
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
      if (toolName.startsWith('mcp_')) void reloadServers();
      saveTools(snapshot.map((tool) => (tool.name === toolName ? { ...tool, ...patch } : tool)));
      setDiagnostics(null);
      void loadOnboarding().catch(() => undefined);
    } catch (err) {
      setTools(snapshot);
      const msg = err instanceof ApiClientError ? err.message : 'Failed to update tool policy.';
      setError(msg);
      toast.error(msg);
    } finally {
      policyMutation.current = false;
      setSavingPolicy(false);
    }
  };

  const runDiagnostics = async () => {
    if (!endpoint || checking) return;
    setDiagnostics(null);
    setChecking(true);
    setError(null);
    try {
      const res = await apiFetch<{ diagnostics: DiagnosticsReport }>(
        `/api/mcp/endpoints/${endpoint.id}/diagnostics${agentId ? '?agent=' + encodeURIComponent(agentId) : ''}`
      );
      setDiagnostics(res.diagnostics);
      toast.success('Endpoint diagnostics completed.');
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Diagnostics check failed.';
      setError(msg);
      toast.error(msg);
    } finally {
      setChecking(false);
    }
  };

  const runHarmlessTest = async () => {
    if (!endpoint || !selectedTestTool || runningTestRead) return;
    setRunningTestRead(true);
    setTestReadError(null);
    setTestReadResult(null);
    try {
      const res = await apiFetch<ReadTestResult>(`/api/mcp/endpoints/${endpoint.id}/test-read`, {
        method: 'POST',
        body: JSON.stringify({ toolName: selectedTestTool, arguments: {} }),
      });
      setTestReadResult(res);
      void loadOnboarding().catch(() => undefined);
      toast.success(`Read test succeeded in ${res.durationMs} ms.`);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Harmless read test failed.';
      setTestReadError(msg);
      toast.error(msg);
    } finally {
      setRunningTestRead(false);
    }
  };

  const filteredTools = tools.filter((t) => {
    if (providerFilter !== 'all' && t.provider !== providerFilter) return false;
    if (riskFilter === 'read' && t.actionType !== 'read') return false;
    if (riskFilter === 'write' && t.actionType === 'read') return false;
    if (search.trim() && !t.name.toLowerCase().includes(search.toLowerCase()) && !t.title.toLowerCase().includes(search.toLowerCase())) {
      return false;
    }
    return true;
  });

  const profileFields = (
    allowedTools: string[] | null,
    setAllowedTools: (value: string[] | null) => void,
    callLimit: number | null,
    setCallLimit: (value: number | null) => void,
    eligibleTools: McpToolPolicy[],
    disabled: boolean
  ) => (
    <div className="ws-stack">
      <div className="ws-two">
        <label className="ws-field">
          Tool access
          <select
            className="ws-input"
            aria-label="Agent tool access"
            value={allowedTools === null ? 'inherit' : 'selected'}
            disabled={disabled || !toolsReady}
            onChange={(e) => setAllowedTools(e.target.value === 'inherit' ? null : [])}
          >
            <option value="inherit">Everything your rules allow</option>
            <option value="selected">Only the actions I pick</option>
          </select>
        </label>
        <label className="ws-field">
          Calls per minute
          <input
            className="ws-input"
            type="number"
            aria-label="Agent calls per minute"
            min={1}
            max={300}
            value={callLimit ?? ''}
            placeholder="No extra cap"
            disabled={disabled}
            onChange={(e) => setCallLimit(e.target.value === '' ? null : Number(e.target.value))}
          />
        </label>
      </div>
      {allowedTools !== null && (
        <div className="ws-stack">
          <div className="grid max-h-52 gap-2 overflow-y-auto sm:grid-cols-2" tabIndex={0} role="group" aria-label="Actions this token may use">
            {eligibleTools.length === 0 ? (
              <p className="ws-muted ws-small">No matching actions.</p>
            ) : (
              eligibleTools.map((tool) => (
                <label key={tool.name} className="ws-check">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={allowedTools.includes(tool.name)}
                    onChange={(e) =>
                      setAllowedTools(e.target.checked ? [...allowedTools, tool.name] : allowedTools.filter((name) => name !== tool.name))
                    }
                  />
                  <span>
                    {tool.title}{' '}
                    <span className="ws-muted">
                      ({appName(tool.provider)}, {tool.actionType})
                    </span>
                  </span>
                </label>
              ))
            )}
          </div>
          <p className="ws-muted ws-small">{allowedTools.length} selected. Zero selected blocks every action.</p>
        </div>
      )}
      <p className="ws-muted ws-small">Your rules, the app permissions and approvals still apply. Leave the call limit blank to use the existing limits.</p>
    </div>
  );

  const nowMs = Date.now();
  const liveTokens = tokens.filter((t) => !t.revokedAt && (!t.expiresAt || Date.parse(t.expiresAt) > nowMs));
  const expiringTokensList = onboarding?.expiringTokens ?? liveTokens.filter((t) => Boolean(t.expiresAt && Date.parse(t.expiresAt) <= nowMs + EXPIRING_TOKEN_WINDOW_MS)).map((t) => ({
    id: t.id,
    name: t.name,
    tokenPrefix: t.tokenPrefix,
    expiresAt: t.expiresAt!,
    lastUsedAt: t.lastUsedAt,
  }));
  const expiredTokensCount = onboarding?.expiredTokensCount ?? tokens.filter((t) => !t.revokedAt && Boolean(t.expiresAt && Date.parse(t.expiresAt) <= nowMs)).length;

  const setup = clientSetup(client, endpoint?.url ?? 'https://YOUR-ENDPOINT/mcp', revealedToken ?? 'YOUR_ACTIONBRIDGE_TOKEN', os);
  const connectedClientToken = tokens.find((t) => !t.revokedAt && (!t.expiresAt || Date.parse(t.expiresAt) > nowMs) && Boolean(t.lastUsedAt));
  const detectedActivity = firstCall
    ? { tokenName: watched?.name ?? 'Your client', lastUsedAt: firstCall }
    : onboarding?.latestClientActivity
      ? { tokenName: onboarding.latestClientActivity.tokenName, lastUsedAt: onboarding.latestClientActivity.lastUsedAt }
      : connectedClientToken
        ? { tokenName: connectedClientToken.name, lastUsedAt: connectedClientToken.lastUsedAt! }
        : null;

  const selectedReadMeta = onboarding?.recommendedReadTools.find((item) => item.name === selectedTestTool) ?? onboarding?.recommendedReadTools[0] ?? null;
  const samplePrompt = selectedReadMeta?.samplePrompt ?? 'List the available ActionBridge tools you can see on my workspace.';

  const groups = allProviders
    .map((id) => ({ id, list: filteredTools.filter((tool) => tool.provider === id) }))
    .filter((group) => group.list.length)
    // Apps you have connected come first.
    .sort((a, b) => Number(b.list.some((t) => t.connected)) - Number(a.list.some((t) => t.connected)));
  const filtering = Boolean(search.trim()) || providerFilter !== 'all' || riskFilter !== 'all';

  return (
    <div className="ws-page" aria-busy={!endpointReady && !error}>
      <PageHeader title="AI clients" intro="Give Claude, Cursor or VS Code one safe connection to your apps.">
        <label className="ws-row ws-small">
          Check as
          <select
            className="ws-input !w-auto"
            aria-label="Inspect permissions"
            disabled={checking}
            value={agentId}
            onChange={(e) => {
              setAgentId(e.target.value);
              setDiagnostics(null);
            }}
          >
            <option value="">Workspace rules</option>
            {liveTokens.map((t) => (
              <option value={t.id} key={t.id}>
                {t.name} · {t.id.slice(0, 6)}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="ws-btn" disabled={checking || !endpoint} onClick={runDiagnostics}>
          {checking ? 'Checking…' : 'Run a connection check'}
        </button>
      </PageHeader>

      {error && (
        <div role="alert" className="ws-notice" data-tone="deny">
          <span>{error}</span>
          {(!endpointReady || !tokensReady || !toolsReady) && (
            <button
              type="button"
              className="ws-btn ws-btn-sm"
              onClick={() => {
                setError(null);
                setRetry((attempt) => attempt + 1);
              }}
            >
              Retry
            </button>
          )}
        </div>
      )}

      <TokenLifecycleBanner
        expiringTokens={expiringTokensList}
        expiredTokensCount={expiredTokensCount}
        onRotate={(suggestedName) => focusRotationForm(suggestedName)}
        onOpenGuide={() => setShowGuides(true)}
      />

      {diagnostics && <DiagnosticsPanel diagnostics={diagnostics} />}

      <section className="ws-card ws-pad ws-stack" aria-label="Connect a client">
        <div className="ws-between">
          <div>
            <h2>Connect a client</h2>
            <p className="ws-small ws-muted">A token becomes connected only after your AI client authenticates against ActionBridge.</p>
          </div>
          {detectedActivity ? (
            <Tag tone="ok">Connected · {detectedActivity.tokenName}</Tag>
          ) : liveTokens.length > 0 ? (
            <Tag tone="wait">Token ready · Awaiting first call</Tag>
          ) : (
            <Tag>Not connected</Tag>
          )}
        </div>

        <OnboardingProgressSteps
          onboarding={onboarding}
          client={client}
          os={os}
          hasRevealedToken={Boolean(revealedToken)}
          hasTestResult={Boolean(testReadResult)}
        />

        <div className="ws-between">
          <div className="ws-seg" role="group" aria-label="AI client">
            {CLIENT_NAMES.map((name) => (
              <button key={name} type="button" aria-pressed={client === name} onClick={() => setClient(name)}>
                {name}
              </button>
            ))}
          </div>
          <div className="ws-seg" role="group" aria-label="Operating system">
            {CLIENT_OSES.map((targetOs) => (
              <button key={targetOs} type="button" aria-pressed={os === targetOs} onClick={() => setOs(targetOs)}>
                {CLIENT_OS_LABELS[targetOs]}
              </button>
            ))}
          </div>
        </div>

        {!revealedToken && (
          <form onSubmit={createToken} className="ws-stack">
            <div className="ws-two">
              <label className="ws-field">
                Name
                <input
                  id="mcp-token-name"
                  ref={tokenNameInputRef}
                  className="ws-input"
                  type="text"
                  required
                  value={newTokenName}
                  onChange={(e) => setNewTokenName(e.target.value)}
                  placeholder={`e.g. ${client === 'Other' ? 'My agent' : client} on my laptop`}
                />
              </label>
              <div className="ws-two !gap-3">
                <label className="ws-field">
                  What it may do
                  <select
                    className="ws-input"
                    aria-label="Token permissions"
                    value={newTokenScope}
                    onChange={(e) => {
                      setSelectedProfileId('custom');
                      setNewTokenScope(e.target.value as 'mcp:tools' | 'mcp:read');
                    }}
                  >
                    <option value="mcp:read">Read only</option>
                    <option value="mcp:tools">Read and write</option>
                  </select>
                </label>
                <label className="ws-field">
                  Expires in
                  <select
                    className="ws-input"
                    aria-label="Token lifetime"
                    value={tokenDays}
                    onChange={(e) => setTokenDays(Number(e.target.value))}
                  >
                    {[1, 7, 30, 90, 365].map((days) => (
                      <option key={days} value={days}>
                        {days} day{days === 1 ? '' : 's'}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
            <PermissionProfilePicker
              profiles={profiles}
              selectedProfileId={selectedProfileId}
              disabled={creatingToken || !toolsReady}
              onApply={applyProfilePreset}
              onPreview={(preset) => openSimulatorFor(`profile:${preset.id}`)}
            />
            <details>
              <summary className="ws-small font-semibold">
                Which apps and limits ({tokenProviders.length} of {allProviders.length} apps)
              </summary>
              <div className="ws-stack mt-3">
                <fieldset>
                  <legend className="ws-small font-semibold mb-2">Token provider access</legend>
                  <div className="ws-chips">
                    {allProviders.map((p) => (
                      <label key={p} className="ws-chip">
                        <input
                          type="checkbox"
                          checked={tokenProviders.includes(p)}
                          onChange={(e) => {
                            setSelectedProfileId('custom');
                            setTokenProviders((prev) => (e.target.checked ? [...prev, p] : prev.filter((v) => v !== p)));
                          }}
                        />
                        {appName(p)}
                      </label>
                    ))}
                  </div>
                </fieldset>
                {profileFields(
                  newAllowedTools,
                  (value) => {
                    setSelectedProfileId('custom');
                    setNewAllowedTools(value);
                  },
                  newCallLimit,
                  (value) => {
                    setSelectedProfileId('custom');
                    setNewCallLimit(value);
                  },
                  tools.filter(
                    (t) =>
                      (tokenProviders.includes(t.provider) && (newTokenScope === 'mcp:tools' || t.actionType === 'read')) ||
                      (newAllowedTools?.includes(t.name) ?? false)
                  ),
                  creatingToken
                )}
              </div>
            </details>
            <div>
              <button
                type="submit"
                className="ws-btn ws-btn-pri"
                disabled={!endpointReady || !toolsReady || creatingToken || savingProfile || revokingId !== null || !endpoint || !tokenProviders.length}
              >
                {creatingToken ? 'Creating…' : 'Create token'}
              </button>
            </div>
          </form>
        )}

        {revealedToken && (
          <div className="ws-notice" data-tone="ok">
            <div className="ws-grow">
              <strong>New MCP access token (shown once)</strong>
              <code className="mt-1 block ws-break">{revealedToken}</code>
            </div>
            <button type="button" className="ws-btn ws-btn-sm" onClick={() => copyText('newToken', revealedToken)}>
              {copiedKey === 'newToken' ? 'Copied' : 'Copy token'}
            </button>
            <button type="button" className="ws-btn ws-btn-sm" onClick={() => setRevealedToken(null)}>
              Dismiss secret
            </button>
          </div>
        )}

        {endpoint && (
          <div className="ws-stack !gap-2 min-w-0">
            <div className="ws-between">
              <span className="ws-small ws-muted">{setup.where}</span>
              <button type="button" className="ws-btn ws-btn-sm" onClick={() => copyText('setup', setup.code)}>
                {copiedKey === 'setup' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                {copiedKey === 'setup' ? 'Copied' : 'Copy setup'}
              </button>
            </div>
            <pre tabIndex={0} aria-label={`${client} setup`} className="ws-code">
              {setup.code}
            </pre>
            {!revealedToken && (
              <p className="ws-small ws-muted">Create a token above and it is filled in here. Keep files containing a token out of version control.</p>
            )}
          </div>
        )}

        <div className="ws-two">
          <section className="ws-service-item" aria-label="Live connection status" aria-live="polite">
            <div className="ws-between !gap-2">
              <div className="ws-row !gap-2">
                <ShieldCheck size={15} aria-hidden="true" />
                <strong>Live client detection</strong>
              </div>
              {detectedActivity ? <Tag tone="ok">Connected</Tag> : liveTokens.length > 0 ? <Tag tone="wait">Awaiting first call</Tag> : <Tag>No token</Tag>}
            </div>
            <p className="ws-small ws-muted">
              {detectedActivity
                ? `Authenticated client activity recorded for ${detectedActivity.tokenName} ${ago(detectedActivity.lastUsedAt)}.`
                : liveTokens.length > 0
                  ? 'Active token issued, but no AI client has authenticated with /mcp yet.'
                  : 'Create an access token first, then paste the configuration into your AI client.'}
            </p>
            <div className="ws-row !gap-2 mt-1">
              <button type="button" className="ws-btn ws-btn-sm" disabled={checkingConnection} onClick={() => void refreshConnectionStatus()}>
                <RefreshCcw size={13} className={checkingConnection ? 'animate-spin' : ''} aria-hidden="true" />
                {checkingConnection ? 'Checking…' : 'Check connection'}
              </button>
              <button type="button" className="ws-btn ws-btn-sm" disabled={checking || !endpoint} onClick={runDiagnostics}>
                Troubleshoot
              </button>
              {watching && (
                <button
                  type="button"
                  className="ws-btn ws-btn-sm"
                  onClick={() => {
                    setWatching(null);
                    setRevealedToken(null);
                  }}
                >
                  {firstCall ? 'Add another client' : 'Stop watching'}
                </button>
              )}
            </div>
          </section>

          <section className="ws-service-item" aria-label="Harmless test request">
            <div className="ws-between !gap-2">
              <div className="ws-row !gap-2">
                <Terminal size={15} aria-hidden="true" />
                <strong>Verify with a harmless test</strong>
              </div>
              {onboarding?.latestMcpCall || onboarding?.latestMcpRead ? (
                <Tag tone="ok">Client verified</Tag>
              ) : testReadResult ? (
                <Tag tone="ok">Endpoint tested</Tag>
              ) : (
                <Tag>Step 7</Tag>
              )}
            </div>
            <p className="ws-small ws-muted ws-break">Prompt: &ldquo;{samplePrompt}&rdquo;</p>
            <div className="ws-row !gap-2 mt-1">
              <button type="button" className="ws-btn ws-btn-sm" onClick={() => copyText('prompt', samplePrompt)}>
                {copiedKey === 'prompt' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                {copiedKey === 'prompt' ? 'Copied' : 'Copy prompt'}
              </button>
              {endpoint && (
                <button type="button" className="ws-btn ws-btn-sm" onClick={() => copyText('testCmd', setup.testCommand)}>
                  {copiedKey === 'testCmd' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  {copiedKey === 'testCmd' ? 'Copied' : 'Copy test command'}
                </button>
              )}
            </div>
            {onboarding && onboarding.recommendedReadTools.length > 0 ? (
              <div className="ws-row !gap-2 mt-2">
                <select
                  className="ws-input ws-grow !min-h-[31px] !py-1 !text-xs"
                  aria-label="Harmless test action"
                  value={selectedTestTool}
                  disabled={runningTestRead}
                  onChange={(e) => setSelectedTestTool(e.target.value)}
                >
                  {onboarding.recommendedReadTools.map((tool) => (
                    <option key={tool.name} value={tool.name}>
                      {tool.displayName}: {tool.title}
                    </option>
                  ))}
                </select>
                <button type="button" className="ws-btn ws-btn-sm" disabled={runningTestRead || !endpoint} onClick={() => void runHarmlessTest()}>
                  <Play size={12} aria-hidden="true" />
                  {runningTestRead ? 'Testing…' : 'Run test read'}
                </button>
              </div>
            ) : (
              <p className="ws-small ws-muted mt-1">
                No zero-argument read actions enabled yet. <Link href="/integrations" className="ws-link">Connect an app</Link> or enable a read action under Rules below.
              </p>
            )}
            {testReadError && (
              <p role="alert" className="ws-small text-[var(--ab-deny)] mt-1 ws-break">
                {testReadError}
              </p>
            )}
            {testReadResult && (
              <pre tabIndex={0} aria-label="Test read preview" className="ws-code mt-2 max-h-40">
                {`${testReadResult.toolName} (${testReadResult.durationMs} ms):\n${JSON.stringify(testReadResult.preview, null, 2)}`}
              </pre>
            )}
          </section>
        </div>

        <details
          open={showGuides}
          onToggle={(e) => setShowGuides(e.currentTarget.open)}
          className="border-t border-[var(--ab-border)] pt-3"
        >
          <summary className="ws-small font-semibold">
            {client} ({CLIENT_OS_LABELS[os]}) instructions, compatibility &amp; reconnection guide
          </summary>
          <div className="ws-two mt-3">
            <div className="ws-stack !gap-2">
              <h3 className="ws-small">{CLIENT_OS_LABELS[os]} setup steps</h3>
              <ol className="list-decimal pl-5 ws-small ws-muted space-y-1">
                {setup.steps.map((stepText) => (
                  <li key={stepText}>{stepText}</li>
                ))}
              </ol>
              <h3 className="ws-small mt-2">Reconnection &amp; token rotation</h3>
              <ol className="list-decimal pl-5 ws-small ws-muted space-y-1">
                {setup.reconnectSteps.map((stepText) => (
                  <li key={stepText}>{stepText}</li>
                ))}
              </ol>
            </div>
            <div className="ws-stack !gap-2">
              <h3 className="ws-small">Compatibility &amp; handshake check</h3>
              <dl className="ws-compat-grid ws-small">
                <dt>Transport</dt>
                <dd>{setup.compatibility.transport}</dd>
                <dt>Authentication</dt>
                <dd>{setup.compatibility.auth}</dd>
                <dt>Requirements</dt>
                <dd>{setup.compatibility.requirements}</dd>
                <dt>Notes</dt>
                <dd>{setup.compatibility.notes}</dd>
              </dl>
              {endpoint && (
                <>
                  <pre tabIndex={0} aria-label={`${CLIENT_OS_LABELS[os]} handshake command`} className="ws-code">
                    {setup.testCommand}
                  </pre>
                  {client === 'Other' && (
                    <pre tabIndex={0} className="ws-code">
                      {`npx @modelcontextprotocol/inspector --cli ${endpoint.url} --transport http --method tools/list --header "Authorization: Bearer <YOUR_MCP_TOKEN>"\n\nProtected Resource Metadata (RFC 9728):\n${endpoint.protectedResourceMetadataUrl}\n\nAuthorization Server Metadata (RFC 8414):\n${endpoint.authorizationServerMetadataUrl}`}
                    </pre>
                  )}
                </>
              )}
            </div>
          </div>
        </details>
      </section>

      <section className="ws-card">
        <div className="ws-card-head">
          <div>
            <h2>Your tokens</h2>
            <p>One per client, so you can revoke or rotate any credential on its own.</p>
          </div>
        </div>
        {profile && (
          <form
            aria-label="Edit agent permission profile"
            onSubmit={(e) => {
              e.preventDefault();
              void saveProfile();
            }}
            className="ws-stack border-t border-[var(--ab-border)] p-[18px]"
          >
            <div className="ws-between">
              <h3>Limits for {profile.name}</h3>
              <button type="button" className="ws-btn ws-btn-sm" disabled={savingProfile} onClick={() => setProfile(null)}>
                Cancel
              </button>
            </div>
            {profileFields(
              profile.allowedTools,
              (allowedTools) => setProfile((current) => (current ? { ...current, allowedTools } : current)),
              profile.maxCallsPerMinute,
              (maxCallsPerMinute) => setProfile((current) => (current ? { ...current, maxCallsPerMinute } : current)),
              tools,
              savingProfile
            )}
            <div>
              <button type="submit" className="ws-btn ws-btn-pri" disabled={savingProfile || !toolsReady || !tokensReady}>
                {savingProfile ? 'Saving…' : 'Save agent policy'}
              </button>
            </div>
          </form>
        )}
        {tokens.length === 0 ? (
          <p className="ws-pad ws-muted border-t border-[var(--ab-border)]">
            {loadingTokens ? 'Loading tokens…' : error ? 'Token list unavailable.' : 'No MCP access tokens created yet.'}
          </p>
        ) : (
          <div className="ws-scroll" role="region" aria-label="Client access tokens" tabIndex={0}>
            <table className="ws-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Access</th>
                  <th>Status</th>
                  <th>Last used</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((tok) => {
                  const expiresMs = tok.expiresAt ? Date.parse(tok.expiresAt) : null;
                  const expired = Boolean(expiresMs && expiresMs <= nowMs);
                  const expiringSoon = Boolean(!tok.revokedAt && !expired && expiresMs && expiresMs <= nowMs + EXPIRING_TOKEN_WINDOW_MS);
                  const connected = Boolean(!tok.revokedAt && !expired && tok.lastUsedAt);
                  return (
                    <tr key={tok.id}>
                      <td>
                        <strong>{tok.name}</strong>
                        <div className="ws-muted ws-small">
                          <code>{tok.tokenPrefix}…</code>
                        </div>
                      </td>
                      <td className="ws-small">
                        <div>{tok.scopes.includes('mcp:tools') ? 'Read and write' : 'Read only'}</div>
                        <div className="ws-muted">
                          {!tok.allowedProviders.length
                            ? 'All apps (legacy unrestricted)'
                            : allProviders.every((p) => tok.allowedProviders.includes(p))
                              ? 'All apps'
                              : tok.allowedProviders.map(appName).join(', ')}
                        </div>
                        <div className="ws-muted">
                          {tok.allowedTools == null ? 'All allowed actions' : `${tok.allowedTools.length} selected tools`}
                          {tok.maxCallsPerMinute ? ` · ${tok.maxCallsPerMinute}/min` : ''}
                        </div>
                      </td>
                      <td>
                        <div className="ws-row !gap-1.5">
                          <Tag tone={tok.revokedAt || expired ? 'deny' : connected ? 'ok' : 'wait'}>
                            {tok.revokedAt ? 'Revoked' : expired ? 'Expired' : connected ? 'Connected' : 'Awaiting connection'}
                          </Tag>
                          {expiringSoon && <Tag tone="wait">Expiring soon</Tag>}
                        </div>
                      </td>
                      <td className="ws-small ws-muted">
                        <div>{tok.lastUsedAt ? ago(tok.lastUsedAt) : 'Never authenticated'}</div>
                        {tok.expiresAt && (
                          <div>{expired ? `Expired ${ago(tok.expiresAt)}` : `Expires ${ago(tok.expiresAt)}`}</div>
                        )}
                      </td>
                      <td>
                        <div className="ws-row justify-end !flex-nowrap">
                          {!tok.revokedAt && (
                            <button
                              type="button"
                              className="ws-btn ws-btn-sm"
                              onClick={() => focusRotationForm(expired ? tok.name : `${tok.name} (rotated)`)}
                            >
                              Reconnect
                            </button>
                          )}
                          {!tok.revokedAt && !expired && (
                            <button
                              type="button"
                              className="ws-btn ws-btn-sm"
                              aria-label={`Simulate permissions for ${tok.name}`}
                              onClick={() => openSimulatorFor(`token:${tok.id}`)}
                            >
                              Simulate
                            </button>
                          )}
                          {!tok.revokedAt && !expired && (
                            <button
                              type="button"
                              className="ws-btn ws-btn-sm"
                              disabled={!toolsReady || !tokensReady || savingProfile || creatingToken || revokingId !== null}
                              onClick={() =>
                                setProfile({
                                  id: tok.id,
                                  name: tok.name,
                                  allowedTools: tok.allowedTools ?? null,
                                  maxCallsPerMinute: tok.maxCallsPerMinute ?? null,
                                })
                              }
                            >
                              Edit limits
                              <span className="sr-only"> — Edit agent policy {tok.name}</span>
                            </button>
                          )}
                          {!tok.revokedAt && (
                            <button
                              type="button"
                              className="ws-btn ws-btn-sm ws-btn-bad"
                              aria-label={`Revoke token ${tok.name}`}
                              disabled={!tokensReady || revokingId !== null || creatingToken || savingProfile}
                              onClick={() => void revokeToken(tok.id)}
                            >
                              {revokingId === tok.id ? 'Revoking…' : 'Revoke'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <PermissionSimulatorPanel
        sectionRef={simulatorRef}
        endpointId={endpoint?.id ?? null}
        profiles={profiles}
        tokens={tokens}
        providerOptions={allProviders}
        appName={appName}
        subjectValue={simulatorSubject}
        onSubjectChange={setSimulatorSubject}
        runSignal={simulatorRunSignal}
      />

      <section className="ws-card" aria-label="Rules">
        <div className="ws-card-head">
          <div>
            <h2>Rules</h2>
            <p>These apply to every client. A token can only narrow them.</p>
          </div>
        </div>
        {endpoint && (
          <div className="ws-stack border-t border-[var(--ab-border)] p-[18px]">
            <label className="ws-between">
              <span>
                <strong>Always ask before any write</strong>
                <span className="block ws-muted ws-small">Writes and deletes stop for your approval, whatever each action says.</span>
              </span>
              <ToggleSwitch
                tone="amber"
                ariaLabel="Always ask before any write"
                disabled={savingPolicy || !endpointReady}
                checked={endpoint.requireApprovalForWrites}
                onChange={(checked) => void toggleEndpointSetting({ requireApprovalForWrites: checked })}
              />
            </label>
            <label className="ws-between">
              <span>
                <strong>Endpoint enabled</strong>
                <span className="block ws-muted ws-small ws-break">{endpoint.url}</span>
              </span>
              <ToggleSwitch
                ariaLabel="Endpoint enabled"
                disabled={savingPolicy || !endpointReady}
                checked={endpoint.enabled}
                onChange={(checked) => void toggleEndpointSetting({ enabled: checked })}
              />
            </label>
            <details>
              <summary className="ws-small font-semibold">
                Apps clients may reach ({BUILT_IN.filter((p) => !endpoint.allowedProviders.length || endpoint.allowedProviders.includes(p)).length} of {BUILT_IN.length})
              </summary>
              <div className="ws-chips mt-3">
                {BUILT_IN.map((p) => (
                  <button
                    key={p}
                    type="button"
                    className="ws-chip"
                    disabled={savingPolicy || !endpointReady}
                    aria-pressed={endpoint.allowedProviders.length === 0 || endpoint.allowedProviders.includes(p)}
                    onClick={() => toggleProviderAccess(p)}
                  >
                    {providerName(p)}
                  </button>
                ))}
              </div>
            </details>
          </div>
        )}
        <div className="ws-row border-t border-[var(--ab-border)] p-[18px]">
          <input
            className="ws-input ws-grow !w-auto"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search tool permissions"
            placeholder="Search actions"
          />
          <div className="ws-seg" role="group" aria-label="Kind of action">
            {(['all', 'read', 'write'] as const).map((r) => (
              <button key={r} type="button" aria-pressed={riskFilter === r} onClick={() => setRiskFilter(r)}>
                {r === 'all' ? 'All' : r === 'read' ? 'Reads' : 'Writes'}
              </button>
            ))}
          </div>
          <select
            className="ws-input !w-auto"
            aria-label="Filter tool permissions by provider"
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
          >
            <option value="all">All apps</option>
            {allProviders.map((p) => (
              <option key={p} value={p}>
                {appName(p)}
              </option>
            ))}
          </select>
        </div>
        {!toolsReady && !tools.length && <p className="ws-pad ws-muted border-t border-[var(--ab-border)]">Loading actions…</p>}
        {toolsReady && !groups.length && <p className="ws-pad ws-muted border-t border-[var(--ab-border)]">No actions match.</p>}
        {groups.map((group) => (
          <details key={`${group.id}-${filtering}`} className="border-t border-[var(--ab-border)]" open={filtering || undefined}>
            <summary className="flex items-center gap-3 px-[18px] py-3">
              <AppIcon provider={group.id} size={30} />
              <strong>{appName(group.id)}</strong>
              <span className="ws-muted ws-small">
                {group.list.length} action{group.list.length === 1 ? '' : 's'}
                {group.list.some((t) => t.connected) ? '' : ', not connected'}
              </span>
            </summary>
            <div className="ws-list border-t border-[var(--ab-border)]">
              {group.list.map((t) => {
                const forced = t.actionType !== 'read' && Boolean(endpoint?.requireApprovalForWrites);
                const value = !t.enabled ? 'Block' : t.requireApproval || forced ? 'Ask' : 'Allow';
                return (
                  <div key={t.name}>
                    <div className="ws-grow min-w-[13rem]">
                      <div className="ws-row">
                        <strong>{t.title || actionLabel(t.name)}</strong>
                        <Tag tone={t.actionType === 'read' ? undefined : t.actionType === 'write' ? 'wait' : 'deny'}>
                          {t.actionType === 'read' ? 'reads' : t.actionType === 'write' ? 'writes' : 'deletes'}
                        </Tag>
                        {t.connected && !t.scopesSatisfied && <Tag tone="wait">missing permission</Tag>}
                      </div>
                      <code className="ws-muted ws-break">{t.name}</code>
                      {changedTools.has(t.name) && (
                        <p className="ws-small">
                          <Tag tone="wait">Changed on the server</Tag> Check what it does now before allowing it.
                        </p>
                      )}
                    </div>
                    <div className="ws-seg" role="group" aria-label={`Rule for ${t.name}`}>
                      {(['Allow', 'Ask', 'Block'] as const).map((option) => (
                        <button
                          key={option}
                          type="button"
                          data-tone={option === 'Allow' ? 'ok' : option === 'Ask' ? 'wait' : 'deny'}
                          aria-pressed={value === option}
                          disabled={savingPolicy || !endpointReady || !toolsReady || (option === 'Allow' && forced)}
                          onClick={() =>
                            void updateToolPolicy(t.name, option === 'Block' ? { enabled: false } : { enabled: true, requireApproval: option === 'Ask' })
                          }
                        >
                          {option}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </details>
        ))}
      </section>
    </div>
  );
}
