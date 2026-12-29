'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useConfirm } from '@/components/app/ConfirmProvider';
import { EmailStatus } from '@/components/app/EmailStatus';
import { NotificationSettings } from '@/components/app/NotificationSettings';
import { PageHeader, Tag } from '@/components/app/ui';
import { useVerifiedWorkspaceUser, useWorkspaceSnapshot } from '@/components/WorkspaceSnapshots';
import { useTheme } from '@/components/ThemeProvider';
import { useToast } from '@/components/ToastProvider';
import { ApiClientError, apiFetch, READ_TIMEOUT_MS } from '@/lib/api';

interface SessionInfo {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  expiresAt: string;
  lastSeenAt: string;
  isCurrent: boolean;
}

function describeDevice(userAgent: string | null): string {
  if (!userAgent) return 'Browser / API session';
  const browser = /Edg\//i.test(userAgent)
    ? 'Edge'
    : /Chrome\//i.test(userAgent) && !/Chromium\//i.test(userAgent)
      ? 'Chrome'
      : /Firefox\//i.test(userAgent)
        ? 'Firefox'
        : /Safari\//i.test(userAgent) && !/Chrome\//i.test(userAgent)
          ? 'Safari'
          : 'Browser / API session';
  const os = /Windows/i.test(userAgent)
    ? 'Windows'
    : /iPhone|iPad|iOS/i.test(userAgent)
      ? 'iOS'
      : /Android/i.test(userAgent)
        ? 'Android'
        : /Macintosh|Mac OS X/i.test(userAgent)
          ? 'macOS'
          : /Linux/i.test(userAgent)
            ? 'Linux'
            : null;
  return os ? `${browser} on ${os}` : browser;
}

export default function SettingsPage() {
  const router = useRouter();
  const confirm = useConfirm();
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
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [copiedTenant, setCopiedTenant] = useState(false);

  const loadAll = async (signal?: AbortSignal) => {
    setCheckingSnapshot(true);
    setSessionsError(null);
    try {
      const sessRes = await apiFetch<{ sessions: SessionInfo[] }>('/api/auth/sessions', {signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)]) : AbortSignal.timeout(READ_TIMEOUT_MS), cache:'no-store'});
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
    if (!(await confirm(isCurrent
      ? { title: 'Sign out here?', body: 'Sign out this browser session?', action: 'Sign out', cancel: 'Stay signed in', danger: true }
      : { title: 'Revoke this session?', body: 'Revoke this browser session?', action: 'Revoke', cancel: 'Keep it', danger: true }))) return;
    if (accountMutation.current) return;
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

  const revokeOtherSessions = async () => {
    if (accountMutation.current || !sessions.some((s) => !s.isCurrent)) return;
    if (
      !(await confirm({
        title: 'Sign out all other devices?',
        body: 'Every other browser and device signed in to this account will be revoked immediately. This browser stays signed in.',
        action: 'Sign out others',
        cancel: 'Cancel',
        danger: true,
      }))
    ) {
      return;
    }
    if (accountMutation.current) return;
    setError(null);
    accountMutation.current = true;
    setRevokingOthers(true);
    try {
      const res = await apiFetch<{ ok: true; revokedCount: number }>('/api/auth/sessions', {
        method: 'DELETE',
      });
      setSessions((current) => current.filter((item) => item.isCurrent));
      const msg =
        res.revokedCount === 1
          ? 'Signed out 1 other device.'
          : `Signed out ${res.revokedCount} other devices.`;
      setMessage(msg);
      toast.success(msg);
      await loadAll();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Failed to sign out other devices.';
      setError(msg);
      toast.error(msg);
    } finally {
      accountMutation.current = false;
      setRevokingOthers(false);
    }
  };

  const deleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (accountMutation.current || !user || checkingSnapshot || sessionsError) return;
    if (!(await confirm({ title: 'Delete your account?', body: 'Permanently delete this account and its stored data? This cannot be undone.', action: 'Delete account', cancel: 'Keep my account', danger: true }))) return;
    if (accountMutation.current) return;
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
    <div className="ws-page">
      <PageHeader title="Settings" intro="Your account, the browsers signed in to it, and how ActionBridge looks." />

      {message && <div role="status" className="ws-notice" data-tone="ok">{message}</div>}
      {error && <div role="alert" className="ws-notice" data-tone="deny">{error}</div>}

      {user && (
        <div className="ws-two">
          <section className="ws-card ws-pad ws-stack">
            <div className="flex items-center gap-3">
              <div data-testid="profile-avatar" className="ws-avatar">{initials}</div>
              <div>
                <h2>Account Profile</h2>
                <p className="ws-small ws-muted">Member since {new Date(user.createdAt).toLocaleDateString()}</p>
              </div>
            </div>
            <dl className="ws-kv">
              <dt>Name</dt><dd>{user.name}</dd>
              <dt>Email</dt><dd>{user.email}</dd>
              <dt>Tenant ID</dt>
              <dd className="flex flex-wrap items-center gap-2">
                <code className="ws-break">{user.id}</code>
                <button type="button" className="ws-btn ws-btn-sm" onClick={() => copyTenantId(user.id)} aria-label="Copy Tenant ID">{copiedTenant ? 'Copied' : 'Copy'}</button>
              </dd>
            </dl>
            <EmailStatus />
          </section>

          <section className="ws-card ws-pad ws-stack">
            <h2>Appearance and security</h2>
            <div className="ws-between">
              <span>Appearance: <strong className="capitalize">{theme}</strong></span>
              <button type="button" className="ws-btn" aria-pressed={theme === 'dark'} onClick={toggleTheme}>Switch to {theme === 'dark' ? 'Light' : 'Dark'} Theme</button>
            </div>
            <ul className="ws-small ws-muted list-disc space-y-1 pl-4">
              <li>Connected app credentials are encrypted with AES-256-GCM.</li>
              <li>AI client tokens are separate from your app credentials.</li>
              <li>Changes are protected against requests from other sites.</li>
            </ul>
          </section>
        </div>
      )}

      <NotificationSettings />

      <section className="ws-card">
        <div className="ws-card-head">
          <h2>Active Sessions</h2>
          <div className="ws-row !gap-2">
            {sessions.some((s) => !s.isCurrent) && (
              <button
                type="button"
                className="ws-btn ws-btn-sm ws-btn-bad"
                disabled={checkingSnapshot || !!sessionsError || revokingOthers || revokingId !== null || deleting}
                onClick={() => void revokeOtherSessions()}
              >
                {revokingOthers ? 'Signing out…' : 'Sign out other devices'}
              </button>
            )}
            <Tag>{loading ? 'Loading' : sessionsError && !snapshot ? 'Unavailable' : `${sessions.length} active`}</Tag>
          </div>
        </div>
        <div aria-busy={checkingSnapshot}>
          {loading && <p role="status" className="ws-pad ws-muted ws-small">Loading browser sessions…</p>}
          {sessionsError && <div role="alert" className="ws-pad ws-between ws-small"><span>{sessionsError}</span><button type="button" className="ws-btn ws-btn-sm" onClick={() => void loadAll()}>Retry</button></div>}
          {!loading && !sessionsError && sessions.length === 0 && <p className="ws-pad ws-muted ws-small">No active sessions returned.</p>}
          <div className="ws-list">
            {sessions.map((s) => (
              <div key={s.id}>
                <div className="ws-grow min-w-0">
                  <div className="ws-row">
                    <strong className="ws-break">{describeDevice(s.userAgent)}</strong>
                    {s.isCurrent && <Tag tone="ok">Current</Tag>}
                  </div>
                  <p className="ws-small ws-muted">
                    IP {s.ipAddress || 'unknown'}, last active {new Date(s.lastSeenAt).toLocaleString()}, expires {new Date(s.expiresAt).toLocaleDateString()}
                  </p>
                  {s.userAgent && <p className="ws-small ws-muted ws-break">{s.userAgent}</p>}
                </div>
                <button type="button" className="ws-btn ws-btn-sm ws-btn-bad" disabled={checkingSnapshot || !!sessionsError || revokingOthers || revokingId !== null || deleting} onClick={() => void revokeSession(s.id, s.isCurrent)}>{revokingId === s.id ? 'Revoking...' : 'Revoke'}</button>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="ws-card ws-pad ws-stack !border-[color-mix(in_srgb,var(--ab-deny)_40%,transparent)]">
        <div>
          <h2>Delete account</h2>
          <p className="ws-muted ws-small">Permanently deletes your account, revokes connected app tokens where supported, and removes all stored credentials, client tokens, approvals, automations and logs.</p>
        </div>
        <form onSubmit={deleteAccount} className="ws-row">
          {user?.signInMethod === 'google'
            ? <p className="ws-small ws-muted">For Google accounts, sign in again within 5 minutes before confirming deletion.</p>
            : <input className="ws-input !w-64 max-w-full" type="password" required aria-label="Your password" autoComplete="current-password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} placeholder="Confirm your password" />}
          <button type="submit" className="ws-btn ws-btn-bad" disabled={!user || checkingSnapshot || !!sessionsError || deleting || revokingId !== null}>{deleting ? 'Deleting account...' : 'Delete Account & All Data'}</button>
        </form>
      </section>
    </div>
  );
}
