'use client';

import { useState } from 'react';
import { useConfirm } from '@/components/app/ConfirmProvider';
import { apiFetch } from '@/lib/api';

export function IncomingWebhookSetup({ workflowId, createdAt, onChanged }: {
  workflowId: string; createdAt: string | null; onChanged: () => void;
}) {
  const confirm = useConfirm();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = `/api/workflows/${workflowId}/incoming-webhook`;

  const create = async () => {
    if (createdAt && !(await confirm({ title: 'Make a new address?', body: 'The current address stops working at once. Services that use it need the new one.', action: 'Make new address', cancel: 'Go back', danger: true }))) return;
    setBusy(true); setError('');
    try { setUrl((await apiFetch<{ url: string }>(path, { method: 'POST' })).url); onChanged(); }
    catch (err) { setError(err instanceof Error ? err.message : 'The address could not be created.'); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!(await confirm({ title: 'Remove the address?', body: 'Calls to it will be refused. Runs already queued are not cancelled.', action: 'Remove', cancel: 'Keep it', danger: true }))) return;
    setBusy(true); setError('');
    try { await apiFetch(path, { method: 'DELETE' }); setUrl(''); onChanged(); }
    catch (err) { setError(err instanceof Error ? err.message : 'The address could not be removed.'); }
    finally { setBusy(false); }
  };

  return (
    <section aria-label="Web address" className="ws-stack w-full !gap-2 rounded-[12px] border border-[var(--ab-border)] p-3">
      <div className="ws-between">
        <div>
          <h4 className="font-semibold">Web address</h4>
          <p className="ws-small ws-muted">{createdAt ? `Created ${new Date(createdAt).toLocaleString()}. Anyone who has it can start this automation.` : 'Create an address, then give it to the app that should start this automation.'}</p>
        </div>
        <div className="ws-row">
          <button type="button" className={'ws-btn ws-btn-sm' + (createdAt ? '' : ' ws-btn-pri')} disabled={busy} onClick={() => void create()}>{createdAt ? 'New address' : 'Create address'}</button>
          {createdAt && <button type="button" className="ws-btn ws-btn-sm ws-btn-bad" disabled={busy} onClick={() => void remove()}>Remove</button>}
        </div>
      </div>
      {error && <p role="alert" className="ws-notice" data-tone="deny">{error}</p>}
      {url && <div className="ws-notice ws-stack !gap-2" data-tone="wait">
        <label className="ws-field">Your address, shown once<input readOnly className="ws-input ws-mono" value={url} onFocus={(event) => event.target.select()} /></label>
        <div className="ws-row">
          <button type="button" className="ws-btn ws-btn-sm" onClick={() => void navigator.clipboard?.writeText(url)}>Copy</button>
          <button type="button" className="ws-btn ws-btn-sm" onClick={() => setUrl('')}>Hide</button>
        </div>
        <p className="ws-small">Send a POST with a JSON body. Each field is available to your steps, for example {'{{trigger.message}}'}.</p>
        <pre className="ws-code !whitespace-pre-wrap !break-all">{`curl -X POST "${url}" -H "Content-Type: application/json" -d '{"message":"Hello"}'`}</pre>
        <p className="ws-small ws-muted">If the sender may retry, have it send the same Idempotency-Key header so the automation runs once.</p>
      </div>}
    </section>
  );
}
