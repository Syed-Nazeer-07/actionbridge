'use client';

import {
  Activity,
  Blocks,
  Play,
  Plug,
  LayoutDashboard,
  LogOut,
  List,
  Menu,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Workflow,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, apiFetch, consumeSignIn, clearWorkspaceStartupReads, currentSessionBinding, sessionIdentityPath, workspaceSessionEvent, prefetchWorkspaceRoute, workspaceStatusPath, READ_TIMEOUT_MS } from '@/lib/api';
import { ConfirmProvider } from './app/ConfirmProvider';
import { CommandPalette } from './CommandPalette';
import { ActionBridgeLogo } from './ProviderIcon';
import { useTheme } from './ThemeProvider';
import { WorkspaceSnapshotProvider, type VerifiedWorkspaceUser, type WorkspaceStatus } from './WorkspaceSnapshots';

export type CurrentUser = VerifiedWorkspaceUser;

interface HealthSummary {
  status: string;
  providersCount: number;
  toolsCount: number;
  database?: { ok: boolean; dialect: string };
  queue?: { driver: string; ok: boolean };
}

async function fetchGatewayHealth(): Promise<HealthSummary | null> {
  try {
    const response = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    const body = (await response.json()) as HealthSummary;
    // /health returns 503 for a degraded service; its JSON body is still useful.
    return body?.status === 'ok' || body?.status === 'degraded' ? body : null;
  } catch {
    return null;
  }
}

const ROUTE_TITLES: Record<string, string> = {
  '/overview': 'Home',
  '/integrations': 'Apps',
  '/mcp': 'AI clients',
  '/explorer': 'Try a tool',
  '/approvals': 'Approvals',
  '/workflows': 'Automations',
  '/activity': 'Activity',
  '/settings': 'Settings',
};

const ROUTE_DESCRIPTIONS: Record<string, string> = {
  '/overview': 'Your AI clients, your apps and what needs you.',
  '/integrations': 'Connect an app once. Every client and automation can use it, within your rules.',
  '/mcp': 'Give Claude, Cursor or VS Code one safe connection to your apps.',
  '/explorer': 'Run any action yourself to see what your AI would get.',
  '/workflows': 'When something happens, do something.',
  '/approvals': 'Anything your AI wants to change waits here.',
  '/activity': 'Every call your AI and automations make.',
  '/settings': 'Your account, appearance and signed-in devices.',
};

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();

  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [slowAuth, setSlowAuth] = useState(false);
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceStatus | null>(null);
  const pendingApprovals = workspaceStatus?.pendingApprovals ?? null;
  const [authError, setAuthError] = useState<string | null>(null);
  const [authRetry, setAuthRetry] = useState(0);
  const [logoutError, setLogoutError] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const signingOutRef = useRef(false);
  const sessionGeneration = useRef(0);
  const [health, setHealth] = useState<HealthSummary | null>(null);
  const endpointUrl = workspaceStatus?.endpoint?.url;
  const statusVersion = useRef(0);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileDialogRef = useRef<HTMLDialogElement>(null);
  const mobileCloseButtonRef = useRef<HTMLButtonElement>(null);
  const intentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearIntent = () => { if (intentTimer.current !== null) { clearTimeout(intentTimer.current); intentTimer.current = null; } };
  function prefetchDestination(href: string) {
    if (!user || href === pathname) return;
    clearIntent();
    router.prefetch(href);
    intentTimer.current = setTimeout(() => { intentTimer.current = null; prefetchWorkspaceRoute(href); }, 120);
  }
  useEffect(() => () => { if (intentTimer.current !== null) clearTimeout(intentTimer.current); }, [user?.id]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !mobileOpen && !document.querySelector('dialog[open]:not([data-command-palette])')) {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  const refreshWorkspaceStatus = useCallback(() => {
    const version = ++statusVersion.current;
    const signal = AbortSignal.timeout(15_000);
    void apiFetch<WorkspaceStatus>(workspaceStatusPath, { signal })
      .then(value => { if (statusVersion.current === version) setWorkspaceStatus(value); })
      .catch(() => undefined);
    void fetchGatewayHealth().then(value => { if (statusVersion.current === version) setHealth(value); });
  }, []);

  useEffect(() => {
    let active = true;
    let verified = false;
    let checking = false;
    let retryRejected = false;
    let lastCheck = 0;
    let checkVersion = 0;
    let verifiedBinding: string | null = null;
    const controller = new AbortController();
    const slowTimer = window.setTimeout(() => { if (active && !verified) setSlowAuth(true); }, 4000);

    async function load() {
      if (checking || signingOutRef.current) return;
      checking = true;
      lastCheck = Date.now();
      const version = ++checkVersion;
      const generation = sessionGeneration.current;
      try {
        const me = await apiFetch<{ user: CurrentUser; csrfToken: string }>(sessionIdentityPath, {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(READ_TIMEOUT_MS)]),
        });
        if (!active || version !== checkVersion || generation !== sessionGeneration.current || signingOutRef.current) return;
        const binding = currentSessionBinding();
        if (!binding || binding !== me.csrfToken) {
          // A cookie change during the request must not display the old account.
          setUser(null);
          setWorkspaceStatus(null);
          setAuthError('The browser session changed. Sign in again or retry the connection.');
          verified = false;
          return;
        }
        verifiedBinding = binding;
        verified = true;
        setUser(me.user);
        setAuthError(null);
        setLoadingAuth(false);
        setSlowAuth(false);
        window.clearTimeout(slowTimer);

        refreshWorkspaceStatus();
      } catch (error) {
        if (!active || version !== checkVersion || generation !== sessionGeneration.current || signingOutRef.current) return;
        if (error instanceof ApiClientError && error.status === 401) {
          verified = false;
          clearWorkspaceStartupReads();
          setUser(null);
          statusVersion.current++;
          setWorkspaceStatus(null);
          router.replace(`/auth?mode=signin&next=${encodeURIComponent(window.location.pathname)}`);
        } else if (!verified) {
          setAuthError('The session could not be verified. The server may be waking up or the connection may be slow. Try again.');
        }
      } finally {
        checking = false;
        if (active && retryRejected && !signingOutRef.current) {
          retryRejected = false;
          void load();
        } else if (active && generation === sessionGeneration.current && !signingOutRef.current) setLoadingAuth(false);
      }
    }

    function refreshWhenVisible() {
      if (document.hidden) return;
      if (verified && currentSessionBinding() !== verifiedBinding) onRejected();
      else if (Date.now() - lastCheck >= 60_000) void load();
    }

    const justSignedIn = consumeSignIn();
    if (!justSignedIn) void load();
    prefetchWorkspaceRoute(window.location.pathname, controller.signal);
    if (justSignedIn) {
      // This identity came from a successful authenticated response for the current cookie.
      verified = true;
      lastCheck = Date.now();
      verifiedBinding = currentSessionBinding();
      setUser(justSignedIn);
      setLoadingAuth(false);
      window.clearTimeout(slowTimer);
      refreshWorkspaceStatus();
    }
    const timer = window.setInterval(refreshWhenVisible, 60_000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('focus', refreshWhenVisible);
    function onRejected() {
      if (signingOutRef.current) return;
      clearWorkspaceStartupReads();
      // Hide the old workspace immediately, even before the recheck starts.
      sessionGeneration.current++;
      verified = false;
      verifiedBinding = null;
      setUser(null);
      setPaletteOpen(false);
      setMobileOpen(false);
      setLoadingAuth(true);
      statusVersion.current++;
      setWorkspaceStatus(null);
      setHealth(null);
      if (checking) retryRejected = true;
      else void load();
    }
    function onSessionTransition(event: StorageEvent) {
      if (event.key === workspaceSessionEvent) onRejected();
    }
    window.addEventListener('storage', onSessionTransition);
    window.addEventListener('actionbridge:session-rejected', onRejected);
    return () => {
      active = false;
      statusVersion.current++;
      controller.abort();
      clearWorkspaceStartupReads();
      window.clearTimeout(slowTimer);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      window.removeEventListener('focus', refreshWhenVisible);
      window.removeEventListener('actionbridge:session-rejected', onRejected);
      window.removeEventListener('storage', onSessionTransition);
    };
  }, [router, authRetry, refreshWorkspaceStatus]);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const dialog = mobileDialogRef.current;
    const previousOverflow = document.body.style.overflow;
    const desktop = window.matchMedia('(min-width: 1024px)');
    const closeOnDesktop = () => { if (desktop.matches) setMobileOpen(false); };
    if (dialog && !dialog.open) dialog.showModal();
    document.body.style.overflow = 'hidden';
    mobileCloseButtonRef.current?.focus();
    desktop.addEventListener('change', closeOnDesktop);
    closeOnDesktop();
    return () => {
      desktop.removeEventListener('change', closeOnDesktop);
      if (dialog?.open) dialog.close();
      document.body.style.overflow = previousOverflow;
      mobileMenuButtonRef.current?.focus();
    };
  }, [mobileOpen]);

  const handleLogout = async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setSigningOut(true);
    sessionGeneration.current++;
    setLogoutError(false);
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      signingOutRef.current = false;
      setSigningOut(false);
      setLogoutError(true);
      return;
    }
    clearIntent();
    clearWorkspaceStartupReads();
    statusVersion.current++;
    setWorkspaceStatus(null);
    setUser(null);
    router.replace('/auth?mode=signin');
  };

  const approvalsBadge = pendingApprovals !== null && pendingApprovals > 0 ? pendingApprovals : undefined;
  const navGroups = [
    {
      label: '',
      items: [
        { href: '/overview', label: 'Home', icon: LayoutDashboard },
        { href: '/approvals', label: 'Approvals', icon: ShieldCheck, badge: approvalsBadge },
      ],
    },
    {
      label: 'Set up',
      items: [
        { href: '/mcp', label: 'AI clients', icon: Plug },
        { href: '/integrations', label: 'Apps', icon: Blocks },
      ],
    },
    {
      label: 'Use',
      items: [
        { href: '/workflows', label: 'Automations', icon: Workflow },
        { href: '/explorer', label: 'Try a tool', icon: Play },
        { href: '/activity', label: 'Activity', icon: List },
      ],
    },
  ];
  const settingsItem = { href: '/settings', label: 'Settings', icon: Settings };
  const tabs = [
    { href: '/overview', label: 'Home', icon: LayoutDashboard },
    { href: '/approvals', label: 'Approvals', icon: ShieldCheck, badge: approvalsBadge },
    { href: '/integrations', label: 'Apps', icon: Blocks },
    { href: '/mcp', label: 'Clients', icon: Plug },
  ];

  const navLink = (item: { href: string; label: string; icon: typeof Settings; badge?: number }) => {
    const Icon = item.icon;
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={pathname === item.href ? 'page' : undefined}
        onMouseEnter={() => prefetchDestination(item.href)}
        onMouseLeave={clearIntent}
        onFocus={() => prefetchDestination(item.href)}
        onBlur={clearIntent}
        onClick={() => { clearIntent(); if (user && item.href !== pathname) prefetchWorkspaceRoute(item.href); setMobileOpen(false); }}
        className="ab-nav-item"
      >
        <span className="flex items-center gap-2.5">
          <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
          {item.label}
        </span>
        {item.badge !== undefined && <span className="ws-count">{item.badge}</span>}
      </Link>
    );
  };

  const initials = (user?.name ?? '')
    .split(/\s+/)
    .map((n) => n[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const pageTitle = ROUTE_TITLES[pathname] ?? 'Dashboard';

  const sidebarContent = (
    <div className="ab-sidebar ws-sidebar">
      <div>
        <div className="ws-brand-row">
          <Link href="/overview" className="flex items-center gap-2.5">
            <ActionBridgeLogo className="h-8 w-8 shrink-0" />
            <span className="ws-brand-name">ActionBridge</span>
          </Link>
          <button
            type="button"
            ref={mobileCloseButtonRef}
            onClick={() => setMobileOpen(false)}
            className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 lg:hidden dark:hover:bg-zinc-800"
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <button
          type="button"
          disabled={!user}
          onClick={() => { setMobileOpen(false); setPaletteOpen(true); }}
          className="ws-search disabled:opacity-60"
        >
          <span className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5" />
            <span>Search workspace</span>
          </span>
          <kbd>Ctrl K</kbd>
        </button>

        <nav className="ws-nav" aria-label="Primary Navigation">
          {navGroups.map((group) => (
            <div key={group.label || 'top'}>
              {group.label && <div className="ws-nav-label">{group.label}</div>}
              <div className="space-y-0.5">{group.items.map(navLink)}</div>
            </div>
          ))}
          <div className="mt-4">{navLink(settingsItem)}</div>
        </nav>
      </div>

      <div className="ws-account-footer">
        {user ? <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="ws-avatar">{initials || 'AB'}</div>
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                {user.name}
              </div>
              <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                {user.email}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              title="Toggle theme"
              className="rounded-lg p-1.5 text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              disabled={signingOut}
              aria-label="Sign out"
              title="Sign out"
              className="rounded-lg p-1.5 text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:text-zinc-400 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div> : <div className="flex items-center justify-between gap-2 px-1"><span className="text-xs text-[var(--ab-muted-text)]">Personal workspace</span><button type="button" onClick={toggleTheme} aria-label="Toggle theme" className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">{theme==='dark'?<Sun size={16}/>:<Moon size={16}/>}</button></div>}
      </div>
    </div>
  );

  return (
    <div className="ab-workspace flex min-h-screen">
      <a
        href="#main-content"
        className="sr-only fixed left-4 top-3 z-[70] rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white focus:not-sr-only"
      >
        Skip to main content
      </a>
      <aside className="ws-desktop-sidebar sticky top-0 hidden h-screen shrink-0 lg:block">{sidebarContent}</aside>

      {mobileOpen && (
        <dialog
          ref={mobileDialogRef}
          id="mobile-navigation"
          aria-modal="true"
          aria-label="Navigation menu"
          className="ws-mobile-dialog"
          onCancel={(event) => { event.preventDefault(); setMobileOpen(false); }}
          onKeyDown={(event) => {
            if (event.key !== 'Tab') return;
            const focusables = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
            );
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }}
        >
          <div className="ab-mobile-drawer relative z-10 w-[min(18rem,85vw)] shadow-2xl">{sidebarContent}</div>
          <button
            type="button"
            aria-label="Close navigation overlay"
            className="flex-1 bg-transparent"
            onClick={() => setMobileOpen(false)}
          />
        </dialog>
      )}

      <div className="ws-content flex min-w-0 flex-1 flex-col">
        <header className="ab-workspace-header ws-header sticky top-0 z-30 flex min-w-0 items-center justify-between gap-2 px-4 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
              <span className="font-medium text-zinc-900 dark:text-zinc-100">{pageTitle}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!user}
              onClick={() => setPaletteOpen(true)}
              aria-label="Search workspace" className="ws-mobile-search inline-flex items-center gap-2 lg:hidden"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Search</span>
            </button>
            {approvalsBadge !== undefined && <Link href="/approvals" className="ws-tag" data-tone="wait">{approvalsBadge} waiting</Link>}
            <span
              role="status"
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] font-medium md:inline-flex ${
                health?.status === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300'
                  : health?.status === 'degraded'
                    ? 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300'
                    : 'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'
              }`}
            >
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
              {health?.status === 'ok' ? 'Platform operational' : health?.status === 'degraded' ? 'Platform degraded' : loadingAuth ? (slowAuth ? 'Server starting' : 'Connecting') : 'Status unavailable'}
            </span>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="ab-workspace-main ws-main mx-auto w-full min-w-0 flex-1">
          {logoutError && <div role="alert" className="ws-notice mb-4" >Sign-out request failed. Your session may still be active. <button type="button" onClick={handleLogout} disabled={signingOut} className="underline">Retry sign out</button></div>}
          {user ? <WorkspaceSnapshotProvider key={user.id} user={user} runtime={{
              status: workspaceStatus,
              health: health?.status === 'ok' || health?.status === 'degraded' ? health.status : 'unavailable',
              refresh: refreshWorkspaceStatus,
            }}>
            <ConfirmProvider><div className="ws-route-content">{children}</div></ConfirmProvider>
          </WorkspaceSnapshotProvider> : <div className="ws-page space-y-4">
            <div><h1>{pageTitle}</h1><p className="mt-1 text-sm text-[var(--ab-muted-text)]">{ROUTE_DESCRIPTIONS[pathname] ?? "Personal workspace"}</p></div>
            {authError ? <div role="alert" className="ab-panel space-y-3 p-5"><h2 className="font-semibold">Connection unavailable</h2><p className="text-sm text-[var(--ab-muted-text)]">{authError}</p><button type="button" className="ab-primary-button" onClick={()=>{setAuthError(null);setSlowAuth(false);setLoadingAuth(true);setAuthRetry(n=>n+1);}}>Retry connection</button></div> : <span className="sr-only" role="status">{loadingAuth ? (slowAuth ? 'The server is starting. Your private data will appear when the connection is ready.' : 'Connecting to workspace') : 'Redirecting to sign in'}</span>}
          </div>}
        </main>
      </div>

      <nav className="ws-tabbar" aria-label="Quick navigation">
        {tabs.map(({ href, label, icon: Icon, badge }) => (
          <Link key={href} href={href} aria-current={pathname === href ? 'page' : undefined}>
            <Icon className="h-[18px] w-[18px]" aria-hidden="true" />{label}
            {badge !== undefined && <span className="ws-count">{badge}</span>}
          </Link>
        ))}
        <button
          type="button"
          ref={mobileMenuButtonRef}
          onClick={() => setMobileOpen(true)}
          aria-label="More: open navigation"
          aria-expanded={mobileOpen}
          aria-controls="mobile-navigation"
        >
          <Menu className="h-[18px] w-[18px]" aria-hidden="true" />More
        </button>
      </nav>

      <CommandPalette
        open={Boolean(user) && paletteOpen}
        onClose={() => setPaletteOpen(false)}
        endpointUrl={endpointUrl}
      />
    </div>
  );
}
