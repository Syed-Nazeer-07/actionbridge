'use client';

import { Search } from 'lucide-react';
import { useState, type PointerEvent, type ReactNode } from 'react';
import { ProviderIcon } from '@/components/ProviderIcon';
import { useMotionLoop } from './motion';

const RULES = [['github', 'github_search_issues', 0], ['github', 'github_create_issue', 1], ['slack', 'slack_send_message', 1], ['youtube', 'youtube_upload_video', 2], ['notion', 'notion_search', 0]] as const;

function Rules() {
  const [values, setValues] = useState<number[]>(RULES.map(rule => rule[2]));
  useMotionLoop(async ({ sleep }) => {
    for (;;) {
      await sleep(1300);
      const pick = Math.floor(Math.random() * RULES.length);
      setValues(list => list.map((v, i) => (i === pick ? (v + 1) % 3 : v)));
    }
  });
  return (
    <div className="lp-box">
      {RULES.map(([app, tool], i) => (
        <div className="lp-r" key={tool}>
          <ProviderIcon provider={app} className="lp-ico" /><span className="lp-mono">{tool}</span>
          <span className="lp-seg" data-v={values[i]}><u /><i>Allow</i><i>Ask</i><i>Block</i></span>
        </div>
      ))}
    </div>
  );
}

const HELD = [['slack', 'Send a message', 'Cursor laptop'], ['github', 'Create an issue', 'Claude Code'], ['notion', 'Append blocks', 'VS Code'], ['todoist', 'Complete a task', 'Claude Code'], ['google-calendar', 'Create an event', 'Cursor laptop']] as const;

function Inbox() {
  const [items, setItems] = useState([{ id: 0, approved: false }, { id: 1, approved: true }, { id: 2, approved: true }]);
  useMotionLoop(async ({ sleep }) => {
    for (let id = 3; ; id++) {
      setItems(list => [{ id, approved: false }, ...list].slice(0, 3));
      await sleep(1900);
      await sleep(500);
      setItems(list => list.map((item, i) => (i === 0 ? { ...item, approved: true } : item)));
    }
  });
  return (
    <ul className="lp-inbox">
      {items.map(({ id, approved }) => {
        const [app, title, client] = HELD[id % HELD.length]!;
        return (
          <li key={id}>
            <ProviderIcon provider={app} className="lp-ico" />
            <span><b>{title}</b><small>{client}</small></span>
            <span className="lp-tag" data-tone={approved ? 'ok' : 'w'}>{approved ? 'approved' : 'waiting'}</span>
          </li>
        );
      })}
    </ul>
  );
}

function Mismatch() {
  const [changed, setChanged] = useState(false);
  useMotionLoop(async ({ sleep }) => {
    for (;;) {
      setChanged(false); await sleep(2300);
      setChanged(true); await sleep(2600);
    }
  });
  return (
    <div className="lp-box lp-diff">
      <p>channel: {changed ? <><s>&quot;#engineering&quot;</s> &quot;#everyone&quot;</> : <>&quot;#engineering&quot;</>}</p>
      <p>text: &quot;Ship it&quot;</p>
      <span className="lp-tag" data-tone={changed ? 'no' : 'ok'}>{changed ? 'no match, nothing runs' : 'matches your approval'}</span>
    </div>
  );
}

function Limits() {
  const [calls, setCalls] = useState(12);
  useMotionLoop(async ({ sleep }) => {
    for (;;) {
      await sleep(700);
      setCalls(n => (n > 52 ? 6 : n + Math.floor(Math.random() * 6)));
    }
  });
  return (
    <div className="lp-box lp-pad">
      <div className="lp-r"><b>Cursor laptop</b><span className="lp-tag" data-tone="ok">active</span></div>
      <div className="lp-r">Expires<span className="lp-mono">29d 23h</span></div>
      <p className="lp-rate">Calls this minute: <b>{calls}</b> of 60</p>
      <div className="lp-meter"><i style={{ width: `${(calls / 60) * 100}%` }} /></div>
    </div>
  );
}

const PLAIN = 'ghp_exampleTokenNotReal0123456789';
const POOL = 'ABCDEF0123456789abcdef+/=';

function Sealed() {
  const [text, setText] = useState('v1:9fA3c0E7+bD41aa62/8Ce5F0b9=');
  useMotionLoop(async ({ sleep }) => {
    for (;;) {
      setText(PLAIN); await sleep(1500);
      for (let k = 0; k <= PLAIN.length; k++) {
        setText([...PLAIN].map((ch, i) => (i < k ? POOL[Math.floor(Math.random() * POOL.length)] : ch)).join(''));
        await sleep(45);
      }
      await sleep(2200);
    }
  });
  return (
    <div className="lp-box lp-pad">
      <p className="lp-muted">Your GitHub token, as stored</p>
      <p className="lp-scramble">{text}</p>
      <span className="lp-tag" data-tone="ok">AES-256-GCM</span>
    </div>
  );
}

const CATALOG = [['github', 'github_create_issue'], ['youtube', 'youtube_get_channel_analytics'], ['slack', 'slack_send_message'], ['discord', 'discord_send_message'], ['notion', 'notion_create_page'], ['notion', 'notion_get_page']] as const;
const WORDS = ['create issue', 'analytics', 'send message', 'page'];

function Finder() {
  const [query, setQuery] = useState('');
  useMotionLoop(async ({ sleep }) => {
    for (let i = 0; ; i++) {
      const word = WORDS[i % WORDS.length]!;
      for (let c = 1; c <= word.length; c++) { setQuery(word.slice(0, c)); await sleep(110); }
      await sleep(1800);
      for (let c = word.length; c >= 0; c--) { setQuery(word.slice(0, c)); await sleep(40); }
    }
  });
  const found = CATALOG.filter(([, name]) => query.split(' ').every(part => name.includes(part)));
  return (
    <>
      <div className="lp-search"><Search size={14} /><b>{query}</b></div>
      <div className="lp-box lp-found">
        {(found.length ? found : CATALOG).slice(0, 3).map(([app, name]) => (
          <div className="lp-r" key={name}><ProviderIcon provider={app} className="lp-ico" /><span className="lp-mono">{name}</span></div>
        ))}
      </div>
    </>
  );
}

const EVENTS = [['github', 'github_list_commits', 'ran', 'ok'], ['slack', 'slack_send_message', 'approved', 'ok'], ['notion', 'notion_search', 'ran', 'ok'], ['youtube', 'youtube_update_video', 'blocked', 'no'], ['todoist', 'todoist_create_task', 'waiting', 'w'], ['github', 'github_read_file', 'ran', 'ok']] as const;

function Log() {
  const [rows, setRows] = useState([4, 3, 2, 1, 0]);
  useMotionLoop(async ({ sleep }) => {
    for (let i = 5; ; i++) {
      await sleep(1500);
      setRows(list => [i, ...list].slice(0, 5));
    }
  });
  return (
    <ul className="lp-log lp-box">
      {rows.map(i => {
        const [app, tool, tag, tone] = EVENTS[i % EVENTS.length]!;
        return (
          <li key={i}>
            <time>14:0{i % 6}:{String(((i * 7 + 7) % 50) + 10)}</time>
            <ProviderIcon provider={app} className="lp-ico" /><code>{tool}</code>
            <span className="lp-tag" data-tone={tone}>{tag}</span>
          </li>
        );
      })}
    </ul>
  );
}

function follow(event: PointerEvent<HTMLElement>) {
  const r = event.currentTarget.getBoundingClientRect();
  event.currentTarget.style.setProperty('--mx', `${((event.clientX - r.left) / r.width) * 100}%`);
  event.currentTarget.style.setProperty('--my', `${((event.clientY - r.top) / r.height) * 100}%`);
}

function Cell({ span, title, text, children }: { span: 7 | 5 | 4; title: string; text: string; children: ReactNode }) {
  return (
    <li className={`lp-cell lp-c${span}`} onPointerMove={follow}>
      <div className="lp-art" aria-hidden="true">{children}</div>
      <div className="lp-txt"><h3>{title}</h3><p>{text}</p></div>
    </li>
  );
}

export function Features() {
  return (
    <ul className="lp-bento">
      <Cell span={7} title="Permissions, tool by tool" text="Allow, ask or block each action, then give each client token only the tools it needs."><Rules /></Cell>
      <Cell span={5} title="One approval inbox" text="Every held write from every client lands in the same queue."><Inbox /></Cell>
      <Cell span={4} title="Approvals fit one exact call" text="If the arguments change, the approval stops matching."><Mismatch /></Cell>
      <Cell span={4} title="Tokens with limits" text="Scoped to chosen apps, rate limited, expiring and revocable."><Limits /></Cell>
      <Cell span={4} title="Keys stay on the server" text="Your AI client never receives an app credential."><Sealed /></Cell>
      <Cell span={5} title="Try any tool by hand" text="Search the catalog, fill in a form and see the response before your AI does."><Finder /></Cell>
      <Cell span={7} title="A log you can actually read" text="Filter by app, client or outcome. Secrets are removed before anything is saved."><Log /></Cell>
    </ul>
  );
}
