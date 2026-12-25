'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { AuthFrame } from '@/components/AuthFrame';
import { ApiClientError, apiFetch } from '@/lib/api';

export default function ForgotPasswordPage() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { apiFetch<{ enabled: boolean }>('/api/auth/email').then((value) => setEnabled(value.enabled)).catch(() => setEnabled(false)); }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/api/auth/password/forgot', { method: 'POST', body: JSON.stringify({ email: email.trim() }) });
      setSent(true);
    } catch (caught) {
      setError(caught instanceof ApiClientError ? caught.message : 'Unable to connect. Please try again.');
    } finally { setBusy(false); }
  };

  return <AuthFrame>
    <div className="ab-account-heading">
      <h1>Reset your password</h1>
      <p>We email you a link that works once, for 30 minutes.</p>
    </div>
    {error && <div role="alert" className="ab-account-error">{error}</div>}
    {enabled === false ? <p className="ab-account-hint" role="status">Password reset by email is not set up on this server. Ask whoever runs it.</p>
      : sent ? <p className="ab-account-hint" role="status">If an account with a password uses that address, a link is on its way. Check your spam folder too.</p>
      : <form onSubmit={submit} className="ab-account-form" aria-label="Reset password">
          <fieldset disabled={busy || enabled === null}>
            <div className="ab-account-field">
              <label htmlFor="forgot-email">Email address</label>
              <input id="forgot-email" type="email" autoComplete="email" required maxLength={255} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
            </div>
            <button type="submit" className="ab-primary-button ab-account-submit">{busy ? 'Sending…' : 'Email me a link'}</button>
          </fieldset>
        </form>}
    <p className="ab-account-hint"><Link href="/auth?mode=signin">Back to sign in</Link></p>
  </AuthFrame>;
}
