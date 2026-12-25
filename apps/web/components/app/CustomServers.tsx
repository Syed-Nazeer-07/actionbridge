'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { useConfirm } from '@/components/app/ConfirmProvider';
import { Modal } from '@/components/app/Modal';
import { AppIcon, Tag } from '@/components/app/ui';
import { useToast } from '@/components/ToastProvider';
import { apiFetch } from '@/lib/api';
import { useCustomServers, type CustomServer } from '@/lib/custom-servers';

interface Client { id: string; name: string; allowedProviders: string[]; revokedAt: string | null; expiresAt: string | null }

const KIND = { read: 'reads', write: 'writes', destructive: 'deletes' } as const;

export function CustomServers() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const { servers, failed, reload } = useCustomServers();
  const [open, setOpen] = useState<string | null>(null); // a server id, or 'new'
  const [clients, setClients] = useState<Client[]>([]);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  // Tokens limited to a list of apps need to be told about a server; unlimited ones already can use it.
  const limited = clients.filter((c) => c.allowedProviders.length && !c.revokedAt && (!c.expiresAt || Date.parse(c.expiresAt) > Date.now()));
  const current = servers.find((server) => server.id === open) ?? null;

  const show = (id: string) => {
    setError(null); setName(''); setUrl(''); setToken(''); setChosen([]); setOpen(id);
    apiFetch<{ tokens: Client[] }>('/api/mcp/tokens').then((r) => setClients(r.tokens)).catch(() => setError('Could not load your access tokens.'));
  };
  const close = () => { if (!running.current) { setToken(''); setOpen(null); } };

  const run = async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try { await work(); }
    catch (err) { setError(err instanceof Error ? err.message : 'That did not work.'); }
    finally { running.current = false; setBusy(false); }
  };

  const add = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const { id } = await apiFetch<{ id: string }>('/api/custom-servers', { method: 'POST', body: JSON.stringify({ name, url: url.trim(), token: token.trim(), tokenIds: chosen }) });
      setToken('');
      await reload();
      setOpen(id);
      toast.success(`${name.trim()} connected. Its actions are blocked until you allow them.`);
    });
  };

  const check = (server: CustomServer, newToken?: string) => run(async () => {
    const result = await apiFetch<{ changed: string[]; added: string[]; removed: string[] }>(`/api/custom-servers/${server.id}/sync`, { method: 'POST', body: JSON.stringify(newToken ? { token: newToken } : {}) });
    setToken('');
    await reload();
    const parts = [result.added.length && `${result.added.length} new`, result.changed.length && `${result.changed.length} changed and turned off`, result.removed.length && `${result.removed.length} removed`].filter(Boolean);
    toast.success(parts.length ? `${server.name}: ${parts.join(', ')}.` : newToken ? 'Token replaced.' : `${server.name} has not changed.`);
  });

  const setClient = (server: CustomServer, id: string, allowed: boolean) => run(async () => {
    const tokenIds = allowed ? [...server.clientIds, id] : server.clientIds.filter((value) => value !== id);
    await apiFetch(`/api/custom-servers/${server.id}/clients`, { method: 'PUT', body: JSON.stringify({ tokenIds }) });
    await reload();
  });

  const remove = async (server: CustomServer) => {
    if (!(await confirm({ title: `Remove ${server.name}?`, body: 'Its token, rules and waiting approvals are deleted. History stays in Activity.', action: 'Remove server', cancel: 'Keep it', danger: true }))) return;
    await run(async () => {
      await apiFetch(`/api/custom-servers/${server.id}`, { method: 'DELETE' });
      setOpen(null);
      await reload();
      toast.info(`${server.name} removed.`);
    });
  };

  const tokenField = (label: string) => (
    <label className="ws-field">{label}
      <input className="ws-input" type="password" autoComplete="off" spellCheck={false} disabled={busy} value={token} onChange={(e) => setToken(e.target.value)} />
    </label>
  );
  const clientList = (checked: string[], toggle: (id: string, on: boolean) => void) => (
    <fieldset>
      <legend className="ws-small font-semibold mb-2">Which tokens may use it</legend>
      {limited.length === 0 ? <p className="ws-muted ws-small">Tokens you create from now on can include it.</p> : (
        <div className="ws-chips">{limited.map((c) => <label key={c.id} className="ws-chip"><input type="checkbox" disabled={busy} checked={checked.includes(c.id)} onChange={(e) => toggle(c.id, e.target.checked)} />{c.name}</label>)}</div>
      )}
    </fieldset>
  );

  return (
    <section aria-label="Your MCP servers" className="ws-stack !gap-3">
      <h2>Your MCP servers</h2>
      {failed && <p role="status" className="ws-notice">Could not load your servers. Refresh the page to retry.</p>}
      <div className="ws-apps">
        {servers.map((server) => {
          const changed = server.tools.filter((tool) => tool.changed).length;
          return (
            <article key={server.id} aria-label={server.name} className="ws-card ws-app">
              <AppIcon provider={server.id} size={36} />
              <div className="ws-grow">
                <h3>{server.name}</h3>
                <p className="ws-muted ws-small">{server.tools.length} action{server.tools.length === 1 ? '' : 's'}</p>
                {changed > 0 && <Tag tone="wait">{changed} changed, review</Tag>}
              </div>
              <button type="button" className="ws-btn ws-btn-sm" onClick={() => show(server.id)}>Manage<span className="sr-only"> {server.name}</span></button>
            </article>
          );
        })}
        <article aria-label="Add an MCP server" className="ws-card ws-app">
          <AppIcon provider="mcp-new" size={36} />
          <div className="ws-grow">
            <h3>Any other app</h3>
            <p className="ws-muted ws-small">Add its remote MCP server.</p>
          </div>
          <button type="button" className="ws-btn ws-btn-sm ws-btn-pri" onClick={() => show('new')}>Add server</button>
        </article>
      </div>

      {open === 'new' && (
        <Modal variant="drawer" label="Add an MCP server" onClose={close}>
          <form onSubmit={add} className="ws-stack">
            <div className="ws-between">
              <h2>Add an MCP server</h2>
              <button type="button" className="ws-btn ws-btn-sm" disabled={busy} onClick={close}>Close</button>
            </div>
            <p className="ws-muted">Its actions get the same rules, approvals and history as your other apps.</p>
            <label className="ws-field">Name
              <input className="ws-input" required maxLength={40} disabled={busy} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Linear" />
            </label>
            <label className="ws-field">Server address
              <input className="ws-input" type="url" required disabled={busy} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/mcp" />
            </label>
            {tokenField('Access token (if the server needs one)')}
            <p className="ws-muted ws-small">The token is stored encrypted and sent as a Bearer token. Keep secrets out of the address. Servers that only offer browser sign-in are not supported yet.</p>
            {clientList(chosen, (id, on) => setChosen((list) => on ? [...list, id] : list.filter((value) => value !== id)))}
            <p className="ws-notice">Add only servers you trust. They receive whatever your AI sends them, and they decide what their tools really do. Every action starts blocked.</p>
            {error && <p role="alert" className="ws-notice" data-tone="deny">{error}</p>}
            <button type="submit" className="ws-btn ws-btn-pri" disabled={busy || !name.trim() || !url.trim()}>{busy ? 'Connecting…' : 'Connect server'}</button>
          </form>
        </Modal>
      )}

      {current && (
        <Modal variant="drawer" label={`Manage ${current.name}`} onClose={close}>
          <div className="ws-stack">
            <div className="ws-between">
              <div className="flex items-center gap-3"><AppIcon provider={current.id} size={38} /><h2>{current.name}</h2></div>
              <button type="button" className="ws-btn ws-btn-sm" disabled={busy} onClick={close}>Close</button>
            </div>
            <code className="ws-muted ws-break">{current.url}</code>
            {error && <p role="alert" className="ws-notice" data-tone="deny">{error}</p>}
            <p className="ws-notice">New and changed actions are blocked until you allow them. <Link href="/mcp" className="ws-link">Set rules in AI clients</Link></p>
            <div className="ws-row">
              <button type="button" className="ws-btn ws-btn-sm" disabled={busy} onClick={() => void check(current)}>Check for changes</button>
              <button type="button" className="ws-btn ws-btn-sm ws-btn-bad" disabled={busy} onClick={() => void remove(current)}>Remove</button>
            </div>
            {clientList(current.clientIds, (id, on) => void setClient(current, id, on))}
            <form className="ws-stack !gap-2" onSubmit={(e) => { e.preventDefault(); if (token.trim()) void check(current, token.trim()); }}>
              {tokenField('Replace the token')}
              <button type="submit" className="ws-btn ws-btn-sm justify-self-start" disabled={busy || !token.trim()}>Save token</button>
            </form>
            <div className="ws-stack !gap-2 border-t border-[var(--ab-border)] pt-4">
              <h3>What it can do</h3>
              <p className="ws-muted ws-small">“Reads” and “writes” are what the server says about itself.</p>
              {current.tools.length === 0 && <p className="ws-muted ws-small">The server offers no tools.</p>}
              {current.tools.map((tool) => (
                <div key={tool.name} className="border-t border-[var(--ab-border)] pt-2">
                  <div className="ws-between"><span>{tool.title}</span><span className="ws-row">{tool.changed && <Tag tone="wait">changed</Tag>}<Tag tone={tool.actionType === 'read' ? undefined : 'wait'}>{KIND[tool.actionType]}</Tag></span></div>
                  {tool.description && <p className="ws-muted ws-small ws-break line-clamp-3">{tool.description}</p>}
                  <code className="ws-muted ws-small ws-break">{tool.name}</code>
                </div>
              ))}
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
