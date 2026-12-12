'use client';

import { Check, Copy, Key, Laptop, LoaderCircle, Moon, Shield, Sun, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useVerifiedWorkspaceUser, useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { useTheme } from '@/components/ThemeProvider';
import { useToast } from '@/components/ToastProvider';
import { ApiClientError, apiFetch } from '@/lib/api';

interface SessionInfo {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  expiresAt: string;
  lastSeenAt: string;
  isCurrent: boolean;
}

export default function SettingsPage() {
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();
  const { toast } = useToast();
  const user = useVerifiedWorkspaceUser();
  const [snapshot, saveSnapshot] = useWorkspaceSnapshot<{ sessions: SessionInfo[] }>('settings');
  const [sessions, setSessions] = useState(() => snapshot?.sessions ?? []);
  const [checkingSnapshot, setCheckingSnapshot] = useState(true);
  const [deletePassword, setDeletePassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !snapshot);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const accountMutation = useRef(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [copiedTenant, setCopiedTenant] = useState(false);

  const loadAll = async (signal?: AbortSignal) => {
    setCheckingSnapshot(true);
    setSessionsError(null);
    try {
      const sessRes = await apiFetch<{ sessions: SessionInfo[] }>('/api/auth/sessions', {signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000), cache:'no-store'});
      if (signal?.aborted) return;
      setSessions(sessRes.sessions);
      saveSnapshot({ sessions: sessRes.sessions });
    } catch (err) {
      if (!signal?.aborted) setSessionsError(err instanceof ApiClientError ? err.message : 'Unable to load browser sessions. Please retry.');
    } finally {
      if (!signal?.aborted) { setLoading(false); setCheckingSnapshot(false); }
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, []);

  const copyTenantId = async (id: string) => {
    try { await navigator.clipboard.writeText(id); setCopiedTenant(true); toast.success('Tenant ID copied.'); setTimeout(() => setCopiedTenant(false), 1500); }
    catch { toast.error('Clipboard unavailable. Select and copy the tenant ID manually.'); }
  };

  const revokeSession = async (id: string, isCurrent: boolean) => {
    if (accountMutation.current) return;
    if (!window.confirm(isCurrent ? 'Sign out this browser session?' : 'Revoke this browser session?')) return;
    setError(null);
    accountMutation.current = true;
    setRevokingId(id);
    try {
      await apiFetch(`/api/auth/sessions/${id}`, { method: 'DELETE' });
      if (isCurrent) {
        router.replace('/login');
        return;
      }
      setSessions((current) => current.filter((item) => item.id !== id));
      setMessage('Session revoked.');
      toast.success('Browser session revoked.');
      await loadAll();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Failed to revoke session.';
      setError(msg);
      toast.error(msg);
    } finally {
      accountMutation.current = false;
      setRevokingId(null);
    }
  };

  const deleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (accountMutation.current || !user || checkingSnapshot || sessionsError) return;
    if (!window.confirm('Permanently delete this account and its stored data? This cannot be undone.')) return;
    setError(null);
    accountMutation.current = true;
    setDeleting(true);
    try {
      await apiFetch('/api/auth/account', {
        method: 'DELETE',
        body: JSON.stringify(user?.signInMethod==='google' ? {confirmGoogleDeletion:true} : { password: deletePassword }),
      });
      router.replace('/register');
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Account deletion failed.';
      setError(msg);
      toast.error(msg);
      accountMutation.current = false;
      setDeleting(false);
    }
  };

  const initials = (user?.name || user?.email || 'U').trim().split(/\s+/).map(part=>part[0]??'').join('').slice(0,2).toUpperCase();

  return (
    <div className="ws-page space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Manage your account, sessions and preferences.
        </p>
      </div>

      {message && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          {message}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
        >
          {error}
        </div>
      )}

          {user && (
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="flex items-center gap-3">
                  <div data-testid="profile-avatar" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-zinc-800 text-xs font-semibold text-white dark:bg-zinc-700 dark:text-zinc-100">
                    {initials}
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold">Account Profile</h2>
                    <div className="text-xs text-zinc-500 dark:text-zinc-400">
                      Member since {new Date(user.createdAt).toLocaleDateString()}
                    </div>
                  </div>
                </div>

                <dl className="mt-4 space-y-3 border-t border-zinc-100 pt-4 text-xs dark:border-zinc-800">
                  <div className="flex items-center justify-between gap-4">
                    <dt className="text-zinc-500">Name</dt>
                    <dd className="font-medium text-zinc-900 dark:text-zinc-100">{user.name}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <dt className="text-zinc-500">Email</dt>
                    <dd className="min-w-0 break-all text-right font-medium text-zinc-900 dark:text-zinc-100">{user.email}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <dt className="text-zinc-500">Tenant ID</dt>
                    <dd className="flex items-center gap-1.5 font-mono text-zinc-600 dark:text-zinc-300">
                      <span className="break-all">{user.id}</span>
                      <button
                        type="button"
                        onClick={() => copyTenantId(user.id)}
                        className="rounded p-1 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        aria-label="Copy Tenant ID"
                      >
                        {copiedTenant ? (
                          <Check className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <Copy className="h-3 w-3 text-zinc-400" />
                        )}
                      </button>
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/60">
                <div>
                  <div className="flex items-center gap-2">
                    <Shield className="h-4 w-4 text-indigo-500" />
                    <h2 className="text-sm font-semibold">Security &amp; Appearance</h2>
                  </div>
                  <ul className="mt-3 space-y-2 text-xs text-zinc-600 dark:text-zinc-400">
                    <li className="flex items-center gap-2">
                      <Key className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                      AES-256-GCM credential encryption with per-tenant AAD
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" />
                      Isolated MCP Bearer tokens separate from downstream OAuth credentials
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" />
                      CSRF double-submit protection &amp; Origin validation on state changes
                    </li>
                  </ul>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-4 dark:border-zinc-800">
                  <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                    {theme === 'dark' ? (
                      <Moon className="h-3.5 w-3.5 text-indigo-400" />
                    ) : (
                      <Sun className="h-3.5 w-3.5 text-amber-500" />
                    )}
                    <span>
                      Appearance:{' '}
                      <span className="font-medium capitalize text-zinc-700 dark:text-zinc-200">
                        {theme}
                      </span>
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-pressed={theme === 'dark'}
                    onClick={toggleTheme}
                    className="rounded-xl border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-xs font-medium transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
                  >
                    Switch to {theme === 'dark' ? 'Light' : 'Dark'} Theme
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/60">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Laptop className="h-4 w-4 text-indigo-500" />
                <h2 className="text-sm font-semibold">Active Sessions</h2>
              </div>
              <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 font-mono text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                {loading ? 'Loading' : sessionsError && !snapshot ? 'Unavailable' : `${sessions.length} active`}
              </span>
            </div>

            <div className="mt-4 space-y-2.5" aria-busy={checkingSnapshot}>
              {loading && <div role="status" className="flex items-center gap-2 text-xs text-[var(--ab-muted-text)]"><LoaderCircle size={15} className="animate-spin motion-reduce:animate-none"/> Loading browser sessions…</div>}
              {sessionsError && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ab-muted-text)]"><span>{sessionsError}</span><button type="button" className="ab-secondary-button" onClick={()=>void loadAll()}>Retry</button></div>}
              {!loading && !sessionsError && sessions.length===0 && <p className="text-xs text-[var(--ab-muted-text)]">No active sessions returned.</p>}
              {sessions.map((s) => (
                <div
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-100 bg-zinc-50/60 px-4 py-3 text-xs dark:border-zinc-800 dark:bg-zinc-950/60"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      <span>{s.userAgent || 'Browser / API Session'}</span>
                      {s.isCurrent && (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                          Current
                        </span>
                      )}
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-zinc-500">
                      IP: {s.ipAddress || 'unknown'} · Last active:{' '}
                      {new Date(s.lastSeenAt).toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={checkingSnapshot || !!sessionsError || revokingId !== null || deleting}
                    onClick={() => revokeSession(s.id, s.isCurrent)}
                    className="rounded-xl border border-rose-200 px-3 py-1.5 font-medium text-rose-600 transition hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/10"
                  >
                    {revokingId === s.id ? 'Revoking...' : 'Revoke'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-rose-200 bg-rose-50/40 p-5 dark:border-rose-500/30 dark:bg-rose-500/5">
            <div className="flex items-center gap-2 text-rose-700 dark:text-rose-300">
              <Trash2 className="h-4 w-4" />
              <h2 className="text-sm font-semibold">Danger Zone — Delete Account</h2>
            </div>
            <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
              Permanently deletes your account, revokes connected provider OAuth tokens where
              supported, and cascades removal of all encrypted credentials, MCP tokens, approvals,
              workflows, and logs.
            </p>

            <form onSubmit={deleteAccount} className="mt-4 flex flex-wrap items-center gap-3">
              {user?.signInMethod==='google' ? <p className="text-xs text-[var(--ab-muted-text)]">For Google accounts, sign in again within 5 minutes before confirming deletion.</p> : <input
                type="password"
                required
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="Confirm your password..."
                className="rounded-xl border border-rose-300 bg-white px-3.5 py-2 text-xs outline-none focus:border-rose-500 focus:ring-2 focus:ring-rose-500/20 dark:border-rose-500/40 dark:bg-zinc-950"
              />}
              <button
                type="submit"
                disabled={!user || checkingSnapshot || !!sessionsError || deleting || revokingId !== null}
                className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-rose-500 disabled:opacity-50"
              >
                {deleting ? 'Deleting account...' : 'Delete Account & All Data'}
              </button>
            </form>
          </div>
    </div>
  );
}
