'use client';

import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ProviderIcon } from '@/components/ProviderIcon';

const STEPS = [
  ['Ask', 'You ask in your own client', 'Nothing new to learn. Claude Code, Cursor or VS Code calls ActionBridge as an ordinary MCP server.'],
  ['Check', 'Your rules decide what runs', 'Each tool is allowed, held for approval or blocked, and each client token can be limited to fewer tools.'],
  ['Pause', 'Writes stop and show you exactly why', 'You see the app, the action and every argument before anything leaves the workspace.'],
  ['Approve', 'Approve that one call', 'Your client retries it once with the same arguments. Change one character and it has to ask again.'],
  ['Record', 'Everything is on the record', 'What ran, where, when and who approved it, with secrets removed from the log.'],
] as const;

function Lines({ rows }: { rows: readonly (readonly [string | null, string, string, string?])[] }) {
  return (
    <ul className="lp-lines">
      {rows.map(([app, name, value, tone]) => (
        <li key={name + value}>
          {app && <ProviderIcon provider={app} className="lp-ico" />}{name}
          {tone === undefined ? <span>{value}</span> : <span className="lp-tag" data-tone={tone}>{value}</span>}
        </li>
      ))}
    </ul>
  );
}

const SCENES = [
  <div className="lp-card" key="ask">
    <p className="lp-bubble">Login fails after a token refresh. Find out why and file a bug.</p>
    <Lines rows={[['github', 'github_search_issues', 'read', ''], ['github', 'github_read_file', 'read', ''], ['github', 'github_create_issue', 'write', 'w']]} />
  </div>,
  <div className="lp-card" key="check">
    <h3>Your tool rules</h3>
    <Lines rows={[['github', 'search_issues', 'allow', 'ok'], ['github', 'create_issue', 'ask me', 'w'], ['slack', 'send_message', 'ask me', 'w'], ['youtube', 'update_video', 'blocked', 'no']]} />
  </div>,
  <div className="lp-card lp-card-wait" key="pause">
    <h3>Waiting for you</h3>
    <Lines rows={[[null, 'app', 'GitHub'], [null, 'action', 'create_issue'], [null, 'repo', 'acme/api'], [null, 'title', 'Login fails after refresh']]} />
  </div>,
  <div className="lp-card" key="approve">
    <h3>Approve this write?</h3>
    <p className="lp-muted">github_create_issue in acme/api</p>
    <div className="lp-big-yes">
      <Check size={18} /> Approve once
      <svg viewBox="0 0 24 24"><path d="M5 3l14 8-6 2-3 6z" fill="#fff" stroke="#000" strokeWidth="1.5" /></svg>
    </div>
  </div>,
  <div className="lp-card" key="record">
    <h3>Activity</h3>
    <Lines rows={[['github', 'search_issues', 'ran', 'ok'], ['github', 'read_file', 'ran', 'ok'], ['github', 'create_issue', 'approved by you', 'ok'], ['slack', 'send_message', 'denied', 'no']]} />
  </div>,
];

/** The text scrolls; the picture beside it stays and follows along. */
export function Story() {
  const [active, setActive] = useState(0);
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const pick = () => {
      const middle = window.innerHeight * 0.5;
      let best = 0;
      let distance = Infinity;
      list.current?.querySelectorAll('li').forEach((step, i) => {
        const r = step.getBoundingClientRect();
        const d = Math.abs(r.top + r.height / 2 - middle);
        if (d < distance) { distance = d; best = i; }
      });
      setActive(best);
    };
    pick();
    window.addEventListener('scroll', pick, { passive: true });
    return () => window.removeEventListener('scroll', pick);
  }, []);

  return (
    <div className="lp-story">
      <div>
        <h2>One request, start to finish</h2>
        <ol ref={list}>
          {STEPS.map(([word, title, text], i) => (
            <li className="lp-step" key={word} data-on={i === active || undefined}>
              <em>{word}</em><h3>{title}</h3><p>{text}</p>
            </li>
          ))}
        </ol>
      </div>
      <div className="lp-stick" aria-hidden="true">
        {SCENES.map((scene, i) => <div className="lp-scene" key={scene.key} data-on={i === active || undefined}>{scene}</div>)}
      </div>
    </div>
  );
}
