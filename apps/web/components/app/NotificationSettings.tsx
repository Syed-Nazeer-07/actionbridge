'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiClientError, apiFetch } from '@/lib/api';

type Channel = 'telegram' | 'slack';
interface Settings { channel: Channel | null; target: string; connected: Channel[] }
const NAMES: Record<Channel, string> = { telegram: 'Telegram', slack: 'Slack' };
const message = (error: unknown) => error instanceof ApiClientError ? error.message : 'Unable to connect. Please try again.';

export function NotificationSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [channel, setChannel] = useState<Channel | ''>('');
  const [target, setTarget] = useState('');
  const [chats, setChats] = useState<{ chatId: string; name: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'deny'; text: string } | null>(null);

  const apply = (value: Settings) => { setSettings(value); setChannel(value.channel ?? ''); setTarget(value.target); };
  useEffect(() => { apiFetch<Settings>('/api/notifications').then(apply).catch((error) => setNote({ tone: 'deny', text: message(error) })); }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setNote(null);
    try {
      apply(await apiFetch<Settings>('/api/notifications', { method: 'PUT', body: JSON.stringify({ channel: channel || null, target: target.trim() }) }));
      setNote({ tone: 'ok', text: channel ? `Saved. A test message was sent to ${NAMES[channel]}.` : 'Approval notices are off.' });
    } catch (error) {
      setNote({ tone: 'deny', text: message(error) });
    } finally { setBusy(false); }
  };

  const findChats = async () => {
    setBusy(true);
    setNote(null);
    try {
      const found = (await apiFetch<{ chats: { chatId: string; name: string }[] }>('/api/notifications/chats')).chats;
      setChats(found);
      if (!found.length) setNote({ tone: 'deny', text: 'No chats yet. Send your bot a message in Telegram, then try again.' });
    } catch (error) {
      setNote({ tone: 'deny', text: message(error) });
    } finally { setBusy(false); }
  };

  return (
    <section className="ws-card ws-pad ws-stack" aria-labelledby="notices-heading">
      <div>
        <h2 id="notices-heading">Approval notices</h2>
        <p className="ws-muted ws-small">Get a message when something waits for you. It has a one-line summary and a link, so choose a private chat.</p>
      </div>
      {note && <p role={note.tone === 'ok' ? 'status' : 'alert'} className="ws-notice" data-tone={note.tone}>{note.text}</p>}
      {settings && !settings.connected.length
        ? <p className="ws-small">First connect Telegram or Slack under <Link className="ws-link" href="/integrations">Apps</Link>.</p>
        : <form onSubmit={save} className="ws-stack !gap-3">
            <label className="ws-field">Send notices to
              <select className="ws-input" disabled={!settings || busy} value={channel} onChange={(e) => { const next = e.target.value as Channel | ''; setChannel(next); setTarget(next && next === settings?.channel ? settings.target : ''); setChats(null); }}>
                <option value="">Nowhere (off)</option>
                {settings?.connected.map((name) => <option key={name} value={name}>{NAMES[name]}</option>)}
              </select>
            </label>
            {channel && <label className="ws-field">{channel === 'telegram' ? 'Chat ID' : 'Channel ID'}
              <input className="ws-input" required maxLength={100} disabled={busy} value={target} onChange={(e) => setTarget(e.target.value)} placeholder={channel === 'telegram' ? '123456789' : 'C0123456789'} />
            </label>}
            {channel === 'telegram' && <div className="ws-chips">
              <button type="button" className="ws-btn ws-btn-sm" disabled={busy} onClick={findChats}>Find my chat</button>
              {chats?.map((chat) => <button key={chat.chatId} type="button" className="ws-chip" aria-pressed={target === chat.chatId} onClick={() => setTarget(chat.chatId)}>{chat.name}</button>)}
            </div>}
            <div><button type="submit" className="ws-btn ws-btn-pri" disabled={!settings || busy || (!channel && !settings.channel)}>{busy ? 'Working…' : channel ? 'Save and send a test' : 'Turn off'}</button></div>
          </form>}
    </section>
  );
}
