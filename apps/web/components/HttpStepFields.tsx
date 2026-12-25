'use client';

import { useEffect, useState } from 'react';
import { useConfirm } from '@/components/app/ConfirmProvider';
import { apiFetch } from '@/lib/api';

type Step = Record<string, unknown>;
type Choice = { value: string; label: string };
interface SavedKey { host: string; header: string }

/** The host is typed by the author, so it can be read before any variable. */
export function hostOf(url: unknown): string {
  const origin = /^https:\/\/[^/?#{}\\@\s]+(?=[/?#]|$)/.exec(String(url ?? ''))?.[0];
  try { return origin ? new URL(origin).host : ''; } catch { return ''; }
}

const bodyText = (body: unknown) => body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body, null, 2);

function readBody(text: string): unknown {
  if (!text.trim()) return undefined;
  try { return JSON.parse(text); } catch { return text; }
}

function KeyFields({ host, useKey, onToggle }: { host: string; useKey: boolean; onToggle: (useKey: boolean) => void }) {
  const confirm = useConfirm();
  const [keys, setKeys] = useState<SavedKey[] | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [header, setHeader] = useState('Authorization');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = () => apiFetch<{ keys: SavedKey[] }>('/api/http-keys').then((result) => setKeys(result.keys))
    .catch(() => setError('Saved keys could not be loaded.'));
  useEffect(() => { if (useKey && keys === null) void load(); }, [useKey]);
  const saved = keys?.find((key) => key.host === host);

  const save = async () => {
    setBusy(true); setError('');
    try {
      await apiFetch('/api/http-keys', { method: 'PUT', body: JSON.stringify({ host, header, value }) });
      setValue(''); setReplacing(false); await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'The key could not be saved.'); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!(await confirm({ title: `Remove the key for ${host}?`, body: 'Every step that sends it will fail until you save a new one.', action: 'Remove', cancel: 'Keep it', danger: true }))) return;
    setBusy(true); setError('');
    try { await apiFetch('/api/http-keys/' + encodeURIComponent(host), { method: 'DELETE' }); await load(); }
    catch (err) { setError(err instanceof Error ? err.message : 'The key could not be removed.'); }
    finally { setBusy(false); }
  };

  return (
    <div className="ws-stack !gap-2">
      <label className="ws-check"><input type="checkbox" checked={useKey} onChange={(event) => onToggle(event.target.checked)} /> Send a saved API key</label>
      {useKey && !host && <p className="ws-small ws-muted">Enter the URL first. A key is tied to one host.</p>}
      {useKey && host && <div className="ws-stack !gap-2">
        {error && <p role="alert" className="ws-notice" data-tone="deny">{error}</p>}
        {saved && !replacing ? <div className="ws-row">
          <span className="ws-small ws-break">A key for {host} is saved and sent as {saved.header}.</span>
          <button type="button" className="ws-btn ws-btn-sm" disabled={busy} onClick={() => { setHeader(saved.header); setReplacing(true); }}>Replace</button>
          <button type="button" className="ws-btn ws-btn-sm ws-btn-bad" disabled={busy} onClick={() => void remove()}>Remove</button>
        </div> : keys === null ? <p className="ws-small ws-muted">Checking saved keys…</p> : <>
          <div className="ws-two !gap-3">
            <label className="ws-field">Header name<input className="ws-input" value={header} onChange={(event) => setHeader(event.target.value.trim())} /></label>
            <label className="ws-field">Header value<input className="ws-input" type="password" autoComplete="off" value={value} placeholder="Bearer …" onChange={(event) => setValue(event.target.value)} /></label>
          </div>
          <div className="ws-row">
            <button type="button" className="ws-btn ws-btn-sm" disabled={busy || !header || !value.trim()} onClick={() => void save()}>{busy ? 'Saving…' : `Save key for ${host}`}</button>
            {saved && <button type="button" className="ws-link ws-small" onClick={() => { setReplacing(false); setValue(''); }}>Cancel</button>}
          </div>
          <p className="ws-small ws-muted">Stored encrypted, sent only to {host}, and never shown again.</p>
        </>}
      </div>}
    </div>
  );
}

export function HttpStepFields({ step, index, choices, onChange }: {
  step: Step; index: number; choices: Choice[]; onChange: (patch: Step) => void;
}) {
  const method = String(step.method ?? 'GET');
  const [body, setBody] = useState(() => bodyText(step.body));
  const label = (name: string) => `Step ${index + 1} ${name}`;
  // A changed request needs its consent chosen again.
  const change = (patch: Step) => onChange({ ...patch, allowAutomatedWrite: false });
  const writeBody = (text: string) => { setBody(text); change({ body: readBody(text) }); };
  const picker = (target: string, add: (value: string) => void) => (
    <select aria-label={label('add a value to the ' + target)} className="ws-input ws-small" value="" onChange={(event) => { if (event.target.value) add(event.target.value); }}>
      <option value="">Add a value from the trigger or an earlier step…</option>
      {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
    </select>
  );
  return (
    <div className="ws-stack !gap-3">
      <div className="ws-two !gap-3">
        <label className="ws-field">Method
          <select aria-label={label('method')} className="ws-input" value={method} onChange={(event) => onChange({ method: event.target.value, allowAutomatedWrite: false, requireRunApproval: false })}>
            <option value="GET">GET (read)</option><option value="POST">POST (send)</option><option value="PUT">PUT (replace)</option><option value="PATCH">PATCH (change)</option>
          </select>
        </label>
        <div className="ws-stack !gap-1">
          <label className="ws-field">URL<input aria-label={label('URL')} className="ws-input ws-mono" value={String(step.url ?? '')} placeholder="https://api.example.com/items" onChange={(event) => change({ url: event.target.value.trim() })} /></label>
          {picker('URL', (value) => change({ url: String(step.url ?? '') + value }))}
        </div>
      </div>
      {method !== 'GET' && <div className="ws-stack !gap-1">
        <label className="ws-field">Body (JSON or text)<textarea aria-label={label('body')} className="ws-input ws-mono" rows={5} value={body} placeholder={'{"text": "{{trigger.message}}"}'} onChange={(event) => writeBody(event.target.value)} /></label>
        {picker('body', (value) => writeBody(body + value))}
      </div>}
      <KeyFields host={hostOf(step.url)} useKey={step.useKey === true} onToggle={(useKey) => change({ useKey })} />
      {method !== 'GET' && <div className="ws-notice ws-stack !gap-2" data-tone="wait">
        <label className="ws-field">This step sends data{hostOf(step.url) ? ' to ' + hostOf(step.url) : ''}
          <select aria-label={label('write authorization')} className="ws-input" value={step.requireRunApproval === true ? 'each_run' : step.allowAutomatedWrite === true ? 'automatic' : 'not_authorized'}
            onChange={(event) => onChange({ requireRunApproval: event.target.value === 'each_run', allowAutomatedWrite: event.target.value === 'automatic' })}>
            <option value="not_authorized">Choose authorization</option>
            <option value="each_run">Ask me on each run</option>
            <option value="automatic">Send without asking</option>
          </select>
        </label>
        <p className="ws-small">{step.requireRunApproval === true ? 'The run pauses until you have checked the URL and body and approved them.' : step.allowAutomatedWrite === true ? 'This may change data on the other service without asking you.' : 'Choose how this request is allowed before saving.'}</p>
      </div>}
    </div>
  );
}
