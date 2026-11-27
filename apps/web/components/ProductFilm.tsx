'use client';
import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowRight, Pause, Play, RotateCcw, ShieldCheck, Terminal, Workflow } from 'lucide-react';
import { ActionBridgeLogo, ProviderBadge } from './ProviderIcon';

const scenes = [
  { label: 'Connect', title: 'A request enters the bridge.', body: 'An authenticated MCP client invokes a provider tool.', code: 'tools.call / github_create_issue', note: 'Scoped client identity', icon: Terminal },
  { label: 'Authorize', title: 'Policy decides what happens next.', body: 'Check provider scope, tool permissions and required approval.', code: 'policy.check / approval_required', note: 'Review before execution', icon: ShieldCheck },
  { label: 'Execute', title: 'The approved action moves forward.', body: 'An authorized request reaches the connected provider.', code: 'provider.execute / github_create_issue', note: 'Argument-bound approval', icon: Workflow },
  { label: 'Observe', title: 'Every outcome leaves a trace.', body: 'The activity log records execution results, timing and errors.', code: 'execution.record / execution_log', note: 'Recorded outcome', icon: Activity },
] as const;

export function ProductFilm({ compact = false }: { compact?: boolean }) {
  const [chapter, setChapter] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [visible, setVisible] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const observer = new IntersectionObserver(entries => setVisible(entries[0]?.isIntersecting ?? false), { threshold: .15 });
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!playing || !visible) return;
    const timer = window.setTimeout(() => {
      if (chapter === scenes.length - 1) setPlaying(false);
      else setChapter(chapter + 1);
    }, 2800);
    return () => window.clearTimeout(timer);
  }, [chapter, playing, visible]);
  const scene = scenes[chapter];
  const Icon = scene.icon;
  return <div ref={root} className={'ab-film' + (compact ? ' ab-film-compact' : '')} data-chapter={chapter} data-playing={playing && visible ? 'true' : 'false'}>
    <div className="ab-film-top"><span><i/> PRODUCT FILM</span><span>ILLUSTRATIVE / 04 SCENES</span></div>
    <div className="ab-film-stage">
      <div className="ab-film-grid" aria-hidden="true"/>
      <div className="ab-film-nodes" aria-hidden="true">
        <div className={'ab-film-node' + (chapter===0?' is-active':'')}><Terminal size={25}/><span>CLIENT</span></div>
        <div className="ab-film-wire"><i/></div>
        <div className={'ab-film-core' + (chapter===1?' is-active':'')}><div className="ab-film-ring"/><div className="ab-film-ring second"/><ActionBridgeLogo className="h-12 w-12"/><span>GATEWAY</span></div>
        <div className="ab-film-wire"><i/></div>
        <div className={'ab-film-node' + (chapter>=2?' is-active':'')}><ProviderBadge provider="github"/><span>PROVIDER</span></div>
      </div>
      <div key={chapter} className="ab-film-event"><Icon size={15}/><code>{scene.code}</code></div>
    </div>
    <div className="ab-film-caption"><div key={chapter} className="ab-film-copy"><p className="ab-film-index">0{chapter+1} / {scene.label}</p><h3>{scene.title}</h3><p>{scene.body}</p></div>
      <div className="ab-film-controls"><button type="button" aria-label={playing?'Pause product film':'Play product film'} onClick={()=>{if(!playing&&chapter===3)setChapter(0);setPlaying(!playing)}}>{playing?<Pause size={17}/>:<Play size={17}/>}</button><button type="button" aria-label="Restart product film" onClick={()=>{setPlaying(false);setChapter(0)}}><RotateCcw size={16}/></button></div>
    </div>
    <div className="ab-film-chapters" role="group" aria-label="Product film chapters">{scenes.map((s,i)=><button key={s.label} type="button" aria-pressed={chapter===i} onClick={()=>{setPlaying(false);setChapter(i)}}><i/><span>{s.label}{chapter===i&&<ArrowRight size={12}/>}</span></button>)}</div>
    <p className="ab-film-disclaimer">Interactive animation · simulated request · no provider calls</p>
  </div>;
}

export function ScrollStory() {
  const root = useRef<HTMLElement>(null);
  const [current,setCurrent]=useState(0);
  useEffect(()=>{
    if(!root.current)return;
    const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting)setCurrent(Number((entry.target as HTMLElement).dataset.storyStep))},{rootMargin:'-30% 0px -40% 0px',threshold:0});
    root.current.querySelectorAll('[data-story-step]').forEach(el=>observer.observe(el));
    return ()=>observer.disconnect();
  },[]);
  const scene=scenes[current];
  const Icon=scene.icon;
  return <section ref={root} className="ab-story" aria-label="How ActionBridge handles a request">
    <div className="ab-container ab-story-layout">
      <div className="ab-story-sticky"><p className="ab-eyebrow">The request lifecycle</p><h2>One request.<br/>Four checkpoints.</h2><div className="ab-story-display" data-step={current} aria-hidden="true"><span>0{current+1} / 04</span><div key={current} className="ab-story-symbol"><Icon size={84} strokeWidth={1.2}/></div><code>{scene.code}</code><p>{scene.note}</p><div className="ab-story-progress">{scenes.map((s,i)=><i key={s.label} className={i<=current?'is-filled':''}/>)}</div></div></div>
      <div>{scenes.map((s,i)=><article key={s.label} data-story-step={i} className={'ab-story-step'+(current===i?' is-current':'')}><span className="ab-story-number">0{i+1} / {s.label.toUpperCase()}</span><h3>{s.title}</h3><p>{s.body}</p><code>{s.code}</code></article>)}</div>
    </div>
  </section>;
}
