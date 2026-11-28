'use client';

import {
  Activity,
  Blocks,
  Compass,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  Workflow,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ApiClientError, apiFetch } from '@/lib/api';
import { CommandPalette } from './CommandPalette';
import { ActionBridgeLogo } from './ProviderIcon';
import { useTheme } from './ThemeProvider';

export interface CurrentUser {
  id: string;
  email: string;
  name: string;
}

interface HealthSummary {
  status: string;
  providersCount: number;
  toolsCount: number;
  database?: { ok: boolean; dialect: string };
  queue?: { driver: string; ok: boolean };
}

async function fetchGatewayHealth(): Promise<HealthSummary | null> {
  try {
    const response = await fetch('/health', { cache: 'no-store' });
    const body = (await response.json()) as HealthSummary;
    // /health returns 503 for a degraded service; its JSON body is still useful.
    return body?.status === 'ok' || body?.status === 'degraded' ? body : null;
  } catch {
    return null;
  }
}

const ROUTE_TITLES: Record<string, string> = {
  '/overview': 'Overview',
  '/integrations': 'Integrations',
  '/mcp': 'MCP Server',
  '/explorer': 'Tool Explorer',
  '/approvals': 'Action Approvals',
  '/workflows': 'Workflows',
  '/activity': 'Activity Log',
  '/settings': 'Settings',
};

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();

  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [pendingApprovals, setPendingApprovals] = useState<number | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authRetry, setAuthRetry] = useState(0);
  const [logoutError, setLogoutError] = useState(false);
  const [health, setHealth] = useState<HealthSummary | null>(null);
  const [endpointUrl, setEndpointUrl] = useState<string | undefined>(undefined);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileCloseButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        setAuthError(null);
        const me = await apiFetch<{ user: CurrentUser }>('/api/auth/me');
        if (!active) return;
        setUser(me.user);

        const [approvalsRes, healthRes, epRes] = await Promise.all([
          apiFetch<{ approvals: Array<{ id: string }> }>('/api/approvals?status=pending').catch(
            () => null
          ),
          fetchGatewayHealth(),
          apiFetch<{ endpoints: Array<{ url: string }> }>('/api/mcp/endpoints').catch(() => ({
            endpoints: [],
          })),
        ]);
        if (!active) return;
        setPendingApprovals(approvalsRes ? approvalsRes.approvals.length : null);
        setHealth(healthRes);
        setEndpointUrl(epRes.endpoints[0]?.url);
      } catch (error) {
        if (active) {
          setUser(null);
          if (error instanceof ApiClientError && error.status === 401) router.replace(`/auth?mode=signin&next=${encodeURIComponent(pathname || '/overview')}`);
          else setAuthError('Unable to verify your session. Check your connection and try again.');
        }
      } finally {
        if (active) setLoadingAuth(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [pathname, router, authRetry]);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    mobileCloseButtonRef.current?.focus();
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('keydown', onEscape);
      document.body.style.overflow = previousOverflow;
      mobileMenuButtonRef.current?.focus();
    };
  }, [mobileOpen]);

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      setLogoutError(true);
      return;
    }
    router.replace('/auth?mode=signin');
  };

  const navGroups = [
    {
      label: 'Platform',
      items: [
        { href: '/overview', label: 'Overview', icon: LayoutDashboard },
        { href: '/integrations', label: 'Integrations', icon: Blocks },
        { href: '/mcp', label: 'MCP Server', icon: Server },
        { href: '/explorer', label: 'Tool Explorer', icon: Compass },
      ],
    },
    {
      label: 'Governance',
      items: [
        {
          href: '/approvals',
          label: 'Approvals',
          icon: ShieldCheck,
          badge: pendingApprovals !== null && pendingApprovals > 0 ? pendingApprovals : undefined,
        },
        { href: '/activity', label: 'Activity', icon: Activity },
      ],
    },
    {
      label: 'Automation',
      items: [{ href: '/workflows', label: 'Workflows', icon: Workflow }],
    },
    {
      label: 'Account',
      items: [{ href: '/settings', label: 'Settings', icon: Settings }],
    },
  ];

  if (loadingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-50 dark:bg-[#09090b]">
        <div className="flex items-center gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-3 text-sm text-zinc-600 shadow-xs dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
          <ActionBridgeLogo className="h-6 w-6 animate-pulse" />
          <span>Verifying session...</span>
        </div>
      </div>
    );
  }

  if (authError) return <main className="ab-workspace flex min-h-screen items-center justify-center p-4"><div className="ab-panel max-w-sm space-y-3 p-6" role="alert"><h1 className="text-lg font-semibold">Session check unavailable</h1><p className="text-sm text-[var(--ab-muted-text)]">{authError}</p><button type="button" className="ab-primary-button" onClick={() => { setLoadingAuth(true); setAuthRetry((n) => n + 1); }}>Retry session check</button></div></main>;
  if (!user) return null;

  const initials = user.name
    .split(/\s+/)
    .map((n) => n[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const pageTitle = ROUTE_TITLES[pathname] ?? 'Dashboard';

  const sidebarContent = (
    <div className="ab-sidebar flex h-full min-h-0 flex-col justify-between overflow-y-auto px-4 py-5">
      <div>
        <div className="mb-7 flex items-center justify-between px-2">
          <Link href="/overview" className="flex items-center gap-2.5">
            <ActionBridgeLogo className="h-9 w-9 shrink-0" />
            <div>
              <div className="text-[15px] font-semibold tracking-tight text-[var(--ab-text)]">
                ActionBridge
              </div>
              <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                Personal workspace
              </div>
            </div>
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
          onClick={() => setPaletteOpen(true)}
          className="mb-5 flex w-full items-center justify-between rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-500 transition-colors hover:border-zinc-300 hover:text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/80 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-200"
        >
          <span className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5" />
            <span>Quick jump...</span>
          </span>
          <kbd className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 dark:border-zinc-700 dark:bg-zinc-800">
            Ctrl K
          </kbd>
        </button>

        <nav className="ab-primary-nav space-y-5" aria-label="Primary Navigation">
          {navGroups.map((group) => (
            <div key={group.label}>
              <div className="mb-1.5 px-3 font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                {group.label}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = pathname === item.href;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => setMobileOpen(false)}
                      className={`ab-nav-item group flex items-center justify-between rounded-lg px-3 py-2.5 text-[13px] font-medium transition-all ${
                        active
                          ? 'bg-indigo-50 text-indigo-700 ring-1 ring-inset ring-indigo-500/20 shadow-[inset_3px_0_0_var(--ab-accent)] dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-400/20'
                          : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon
                          className={`h-4 w-4 shrink-0 ${
                            active
                              ? 'text-indigo-600 dark:text-indigo-400'
                              : 'text-zinc-400 group-hover:text-zinc-600 dark:text-zinc-500 dark:group-hover:text-zinc-300'
                          }`}
                        />
                        {item.label}
                      </span>
                      {item.badge !== undefined && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-500/25 dark:text-amber-300">
                          {item.badge}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </div>

      <div className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800/80">
        <div className="rounded-xl border border-zinc-200 bg-zinc-50/80 px-3 py-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-950/70">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-zinc-700 dark:text-zinc-300">Platform health</span>
            <span
              role="status"
              className={health?.status === 'ok'
                ? 'text-emerald-700 dark:text-emerald-400'
                : health?.status === 'degraded'
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-zinc-500 dark:text-zinc-400'}
            >
              {health?.status === 'ok' ? 'Operational' : health?.status === 'degraded' ? 'Degraded' : 'Unavailable'}
            </span>
          </div>
          <div className="mt-1 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
            {health ? `${health.providersCount} providers · ${health.toolsCount} tools` : 'Health check unavailable'}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-600/10 text-xs font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-600/20 dark:bg-indigo-500/20 dark:text-indigo-300">
              {initials || 'AB'}
            </div>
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
              aria-label="Sign out"
              title="Sign out"
              className="rounded-lg p-1.5 text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:text-zinc-400 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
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
      <aside className="sticky top-0 hidden h-screen w-[256px] shrink-0 lg:block">{sidebarContent}</aside>

      {mobileOpen && (
        <div
          id="mobile-navigation"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
          className="fixed inset-0 z-50 flex lg:hidden"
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
            className="flex-1 bg-zinc-950/60 backdrop-blur-xs"
            onClick={() => setMobileOpen(false)}
          />
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="ab-workspace-header sticky top-0 z-30 flex min-w-0 items-center justify-between gap-2 px-4 py-3.5 lg:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              ref={mobileMenuButtonRef}
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
              aria-expanded={mobileOpen}
              aria-controls="mobile-navigation"
              className="rounded-lg p-1.5 text-zinc-600 hover:bg-zinc-100 lg:hidden dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
              <span className="hidden font-mono sm:inline">WORKSPACE</span>
              <span className="hidden sm:inline">/</span>
              <span className="font-medium text-zinc-900 dark:text-zinc-100">{pageTitle}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="hidden items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs text-zinc-500 hover:border-zinc-300 hover:text-zinc-700 sm:inline-flex dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-700"
            >
              <Search className="h-3.5 w-3.5" />
              <span>Command</span>
              <kbd className="font-mono text-[10px]">Ctrl+K</kbd>
            </button>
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
              {health?.status === 'ok' ? 'Platform operational' : health?.status === 'degraded' ? 'Platform degraded' : 'Status unavailable'}
            </span>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="ab-workspace-main mx-auto w-full min-w-0 max-w-[1440px] flex-1 px-4 py-7 sm:px-6 lg:px-10 lg:py-9">
          {logoutError && <div role="alert" className="ab-panel mb-4 p-3 text-sm text-rose-600 dark:text-rose-300">Sign-out request failed. Your session may still be active. <button type="button" onClick={handleLogout} className="underline">Retry sign out</button></div>}
          <div className="ab-route-enter" key={pathname}>{children}</div>
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        endpointUrl={endpointUrl}
      />
    </div>
  );
}
