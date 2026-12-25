'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { AuthFrame } from '@/components/AuthFrame';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useLinkToken } from '@/lib/link-token';

export default function ResetPasswordPage() {
  const token = useLinkToken();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/api/auth/password/reset', { method: 'POST', body: JSON.stringify({ token, password }) });
      setPassword('');
      setDone(true);
    } catch (caught) {
      setError(caught instanceof ApiClientError ? caught.message : 'Unable to connect. Please try again.');
    } finally { setBusy(false); }
  };

  return <AuthFrame>
    <div className="ab-account-heading">
      <h1>Choose a new password</h1>
      <p>This signs you out everywhere and turns off your AI client tokens.</p>
    </div>
    {error && <div role="alert" className="ab-account-error">{error}</div>}
    {done ? <p className="ab-account-hint" role="status">Your password is changed. Sign in, then create new tokens under AI clients and check your automations.</p>
      : token === '' ? <p className="ab-account-hint" role="status">Open this page from the link in your email.</p>
      : <form onSubmit={submit} className="ab-account-form" aria-label="New password">
          <fieldset disabled={busy || !token}>
            <div className="ab-account-field">
              <label htmlFor="new-password">New password</label>
              <input id="new-password" type="password" autoComplete="new-password" required minLength={8} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" />
            </div>
            <button type="submit" className="ab-primary-button ab-account-submit">{busy ? 'Saving…' : 'Change password'}</button>
          </fieldset>
        </form>}
    <p className="ab-account-hint">{done ? <Link href="/auth?mode=signin">Sign in</Link> : <Link href="/forgot-password">Ask for a new link</Link>}</p>
  </AuthFrame>;
}
