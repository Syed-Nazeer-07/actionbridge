'use client';

import { useEffect, useState } from 'react';
import { ApiClientError, apiFetch } from '@/lib/api';

/** Shown only when the server can send email. */
export function EmailStatus() {
  const [state, setState] = useState<{ enabled: boolean; verified: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { apiFetch<{ enabled: boolean; verified: boolean }>('/api/auth/email/verification').then(setState).catch(() => {}); }, []);
  if (!state?.enabled) return null;
  if (state.verified) return <p className="ws-small ws-muted">Email confirmed.</p>;
  const send = async () => {
    setBusy(true);
    try {
      await apiFetch('/api/auth/email/verification', { method: 'POST' });
      setNote('Link sent. It works for 24 hours.');
    } catch (error) {
      setNote(error instanceof ApiClientError ? error.message : 'Unable to send the link.');
    } finally { setBusy(false); }
  };
  return (
    <div className="ws-row ws-small">
      <span>Email not confirmed.</span>
      <button type="button" className="ws-btn ws-btn-sm" disabled={busy} onClick={send}>Send confirmation link</button>
      {note && <span role="status" className="ws-muted">{note}</span>}
    </div>
  );
}
