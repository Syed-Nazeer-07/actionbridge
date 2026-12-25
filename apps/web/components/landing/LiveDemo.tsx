'use client';

import { Check, X } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { ActionBridgeLogo, ProviderIcon } from '@/components/ProviderIcon';
import { PROVIDERS } from '@/lib/provider-directory';
import { CLIENTS, ClientIcon } from './data';
import { PausedContext, useMotionLoop, type Clock } from './motion';
import { drawWires, sendPacket, type Wires } from './wires';

const SCENES = [
  { client: 0, app: 'github', name: 'GitHub', prompt: 'Login fails after a token refresh. File a bug.', read: 'github_search_issues', write: 'github_create_issue',
    args: [['repo', 'acme/api'], ['title', 'Login fails after token refresh'], ['labels', 'bug']] },
  { client: 1, app: 'slack', name: 'Slack', prompt: 'Tell the team the fix is deployed.', read: 'slack_read_messages', write: 'slack_send_message',
    args: [['channel', '#engineering'], ['text', 'The login fix is live.']] },
  { client: 2, app: 'notion', name: 'Notion', prompt: 'Turn today’s standup into a page.', read: 'notion_search', write: 'notion_create_page',
    args: [['parent', 'Team notes'], ['title', 'Standup, Friday'], ['blocks', '6']] },
  { client: 0, app: 'todoist', name: 'Todoist', prompt: 'Remind me to rotate the staging key.', read: 'todoist_list_projects', write: 'todoist_create_task',
    args: [['project', 'Ops'], ['content', 'Rotate staging key'], ['due', 'Monday']] },
] as const;

type Phase = 'idle' | 'reading' | 'waiting' | 'approved' | 'denied';
type Entry = { id: number; app: string; tool: string; tag: string; tone: '' | 'ok' | 'no' };

const GATE: Record<Phase, { title: string; tag: string; tone: string }> = {
  idle: { title: 'ActionBridge', tag: 'ready', tone: '' },
  reading: { title: 'Allowed by your rules', tag: 'read', tone: 'ok' },
  waiting: { title: 'Approve this write?', tag: 'write', tone: 'w' },
  approved: { title: 'Approved once', tag: 'approved', tone: 'ok' },
  denied: { title: 'Nothing was sent', tag: 'denied', tone: 'no' },
};

/**
 * Requests crossing from an AI client, through your rules, to an app.
 * Purely local: it calls nothing. It plays by itself, and waits while you look.
 */
export function LiveDemo() {
  const paused = useContext(PausedContext);
  // The first paint is a complete waiting request, so it reads without motion.
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<Phase>('waiting');
  const [said, setSaid] = useState<string>(SCENES[0].prompt);
  const [tool, setTool] = useState<string>(SCENES[0].write);
  const [hit, setHit] = useState<string | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [auto, setAuto] = useState(false);
  const [pressing, setPressing] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const stage = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const wires = useRef<Wires>({ in: [], out: {} });
  const answer = useRef<((approve: boolean) => void) | null>(null);
  const held = useRef(false);
  const nextId = useRef(0);
  const scene = SCENES[index]!;

  useEffect(() => {
    const host = stage.current;
    const layer = svg.current;
    if (!host || !layer) return;
    const draw = () => { wires.current = drawWires(layer, host); };
    const observer = new ResizeObserver(draw);
    observer.observe(host);
    document.fonts?.ready.then(draw).catch(() => undefined);
    return () => observer.disconnect();
  }, []);

  const record = (app: string, name: string, tag: string, tone: Entry['tone']) => {
    const id = nextId.current++;
    setEntries(list => [{ id, app, tool: name, tag, tone }, ...list].slice(0, 5));
  };

  useMotionLoop(async (clock: Clock) => {
    setAuto(true);
    const send = (path: SVGPathElement | undefined, colour: string, ms: number, back = false) =>
      sendPacket(svg.current, path, colour, ms, back, clock);

    for (let n = 0; ; n++) {
      const i = n % SCENES.length;
      const next = SCENES[i]!;
      setIndex(i); setHit(null); setPhase('idle'); setTool('waiting for a request'); setSaid(''); setAnnouncement('');
      for (let c = 1; c <= next.prompt.length; c++) { setSaid(next.prompt.slice(0, c)); await clock.sleep(24); }
      await clock.sleep(300);

      const out = () => wires.current.out[next.app];
      const inbound = () => wires.current.in[next.client];
      setTool(next.read); setPhase('reading');
      await send(inbound(), 'var(--ab-ok)', 650);
      await send(out(), 'var(--ab-ok)', 650);
      await send(out(), 'var(--ab-ok)', 550, true);
      await send(inbound(), 'var(--ab-ok)', 550, true);
      record(next.app, next.read, 'ran', 'ok');
      await clock.sleep(350);

      setTool(next.write);
      await send(inbound(), 'var(--ab-wait)', 750);
      setPhase('waiting');
      const approved = await new Promise<boolean>((resolve) => {
        let settled = false;
        const settle = (value: boolean) => {
          if (settled) return;
          settled = true; answer.current = null; setPressing(false); resolve(value);
        };
        answer.current = settle;
        void (async () => {
          for (let waited = 0; !settled && waited < 3400;) {
            await clock.sleep(100);
            if (!held.current) waited += 100;
          }
          if (settled) return;
          setPressing(true);
          await clock.sleep(300);
          settle(true);
        })().catch(() => undefined); // The loop was stopped.
      });

      setPhase(approved ? 'approved' : 'denied');
      if (approved) {
        await send(out(), 'var(--ab-ok)', 750);
        setHit(next.app);
        record(next.app, next.write, 'approved', 'ok');
      } else {
        record(next.app, next.write, 'denied', 'no');
        await send(inbound(), 'var(--ab-deny)', 700, true);
      }
      await clock.sleep(2100);
    }
  });

  function choose(approve: boolean) {
    if (phase !== 'waiting') return;
    setAnnouncement(approve
      ? `Approved once. Your client retries with the same arguments and ${scene.name} receives it.`
      : `Denied. ${scene.name} never receives the request.`);
    if (answer.current) { answer.current(approve); return; }
    setPhase(approve ? 'approved' : 'denied');
    setHit(approve ? scene.app : null);
    record(scene.app, scene.write, approve ? 'approved' : 'denied', approve ? 'ok' : 'no');
  }

  function nextExample() {
    const i = (index + 1) % SCENES.length;
    const next = SCENES[i]!;
    setIndex(i); setSaid(next.prompt); setTool(next.write); setPhase('waiting'); setHit(null); setAnnouncement('');
  }

  const gate = GATE[phase];
  const showArgs = phase === 'waiting' || phase === 'approved' || phase === 'denied';

  return (
    <figure className="lp-window" aria-label="Approval request example" data-decision={phase}>
      <div className="lp-chrome" aria-hidden="true">
        <i /><i /><i /><span>Live demo, click Approve or Deny yourself</span>
        <span className="lp-live" data-still={paused || !auto || undefined}><b />{paused ? 'paused' : 'running'}</span>
      </div>
      <div className="lp-stage" ref={stage}>
        <svg className="lp-wires" ref={svg} aria-hidden="true" />
        <div className="lp-col">
          <p className="lp-label">Your AI client</p>
          {CLIENTS.map((client, i) => (
            <div className="lp-client" key={client.name} data-client data-on={i === scene.client || undefined}>
              <ClientIcon index={i} />
              <div><b>{client.name}</b><small>{client.where}</small></div>
            </div>
          ))}
          <p className="lp-say">{said}</p>
        </div>
        <div className="lp-col">
          <div
            className="lp-gate" data-gate data-state={phase}
            onPointerEnter={() => { held.current = true; }}
            onPointerLeave={() => { held.current = false; }}
            onFocus={(event) => { held.current = event.target.matches(':focus-visible'); }}
            onBlur={() => { held.current = false; }}
          >
            <div>
              <div className="lp-gate-head">
                <ActionBridgeLogo className="h-9 w-9" /><b>{gate.title}</b><span className="lp-tag" data-tone={gate.tone}>{gate.tag}</span>
              </div>
              <div className="lp-call">
                {phase !== 'idle' && <ProviderIcon provider={scene.app} className="lp-ico" />}
                <code>{tool}</code>
              </div>
              <dl className="lp-args">
                {showArgs && scene.args.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
              </dl>
              <div className="lp-gate-actions">
                <button type="button" className="lp-yes" data-press={pressing || undefined} aria-disabled={phase !== 'waiting'} onClick={() => choose(true)}><Check size={16} /> Approve once</button>
                <button type="button" aria-disabled={phase !== 'waiting'} onClick={() => choose(false)}><X size={16} /> Deny</button>
              </div>
              {!auto && (phase === 'approved' || phase === 'denied') && (
                <button type="button" className="lp-next" onClick={nextExample}>Try another request</button>
              )}
              <p className="sr-only" role="status">{announcement}</p>
            </div>
          </div>
        </div>
        <div className="lp-col">
          <p className="lp-label">Your apps</p>
          <ul className="lp-apps16" aria-label="Apps in the demo">
            {PROVIDERS.map(({ id, name }) => (
              <li key={id} data-app={id} data-hit={hit === id || undefined} title={name}><ProviderIcon provider={id} /><span className="sr-only">{name}</span></li>
            ))}
          </ul>
        </div>
      </div>
      <ul className="lp-ticker" aria-label="Recent calls">
        {entries.map(entry => (
          <li key={entry.id}><ProviderIcon provider={entry.app} className="h-4 w-4" />{entry.tool}<span className="lp-tag" data-tone={entry.tone}>{entry.tag}</span></li>
        ))}
      </ul>
    </figure>
  );
}
