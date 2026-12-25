'use client';

import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CLIENTS, ClientIcon, TOKEN_PLACEHOLDER, URL_PLACEHOLDER } from './data';
import { useMotionLoop } from './motion';

const server = { url: URL_PLACEHOLDER, headers: { Authorization: `Bearer ${TOKEN_PLACEHOLDER}` } };

const SETUP = [
  { file: 'terminal', reply: '✔ Added MCP server actionbridge\n\n> what issues are open in acme/api?\n✔ github_search_issues ran (read)',
    code: `$ claude mcp add --transport http actionbridge ${URL_PLACEHOLDER} \\\n    --header "Authorization: Bearer ${TOKEN_PLACEHOLDER}"` },
  { file: '.cursor/mcp.json', reply: '✔ actionbridge connected', code: JSON.stringify({ mcpServers: { actionbridge: server } }, null, 2) },
  { file: '.vscode/mcp.json', reply: '✔ actionbridge started', code: JSON.stringify({ servers: { actionbridge: { type: 'http', ...server } } }, null, 2) },
];

export function Connect() {
  const [selected, setSelected] = useState(0);
  const [chosen, setChosen] = useState(false);
  // The whole snippet is always in the page; typing only reveals it.
  const [typed, setTyped] = useState(Infinity);
  const [replied, setReplied] = useState(true);
  const [copied, setCopied] = useState(false);
  const client = CLIENTS[selected]!;
  const setup = SETUP[selected]!;

  useMotionLoop(async ({ sleep }) => {
    setReplied(false);
    for (let c = 0; c <= setup.code.length; c += 2) { setTyped(c); await sleep(16); }
    setTyped(Infinity);
    await sleep(450);
    setReplied(true);
    // Moves on by itself only until someone picks a client.
    if (!chosen) { await sleep(4200); setSelected(i => (i + 1) % SETUP.length); }
  }, [selected, chosen]);

  useEffect(() => setCopied(false), [selected]);

  async function copy() {
    setChosen(true);
    try {
      await navigator.clipboard.writeText(setup.code.replace(/^\$ /, ''));
      setCopied(true);
    } catch {
      setCopied(false); // The snippet stays selectable when clipboard access is blocked.
    }
  }

  return (
    <div className="lp-connect">
      <div role="group" aria-label="AI client">
        {CLIENTS.map((item, i) => (
          <button key={item.name} type="button" className="lp-cl" aria-pressed={i === selected} data-timer={(i === selected && !chosen) || undefined} onClick={() => { setSelected(i); setChosen(true); }}>
            <ClientIcon index={i} />
            <span><b>{item.name}</b><small>{item.how}</small></span>
          </button>
        ))}
      </div>
      <div className="lp-term">
        <div className="lp-chrome">
          <i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /><span>{setup.file}</span>
          <button type="button" onClick={copy}>{copied ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy</>}</button>
        </div>
        <pre tabIndex={0} aria-label={`${client.name} configuration`}>
          <code>{setup.code.slice(0, typed)}<span className="lp-untyped">{typed === Infinity ? '' : setup.code.slice(typed)}</span></code>
          <span className="lp-reply" data-on={replied || undefined}>{`\n\n${setup.reply}`}</span>
        </pre>
      </div>
    </div>
  );
}
