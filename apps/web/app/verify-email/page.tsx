'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AuthFrame } from '@/components/AuthFrame';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useLinkToken } from '@/lib/link-token';

export default function VerifyEmailPage() {
  const token = useLinkToken();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/api/auth/email/verify', { method: 'POST', body: JSON.stringify({ token }) });
      setDone(true);
    } catch (caught) {
      setError(caught instanceof ApiClientError ? caught.message : 'Unable to connect. Please try again.');
    } finally { setBusy(false); }
  };

  return <AuthFrame>
    <div className="ab-account-heading">
      <h1>Confirm your email</h1>
      <p>This shows that the address on your account is yours.</p>
    </div>
    {error && <div role="alert" className="ab-account-error">{error}</div>}
    {done ? <p className="ab-account-hint" role="status">Your email is confirmed.</p>
      : token === '' ? <p className="ab-account-hint" role="status">Open this page from the link in your email.</p>
      : <button type="button" className="ab-primary-button ab-account-submit" disabled={busy || !token} onClick={confirm}>{busy ? 'Confirming…' : 'Confirm my email'}</button>}
    <p className="ab-account-hint"><Link href="/overview">Go to your workspace</Link></p>
  </AuthFrame>;
}
