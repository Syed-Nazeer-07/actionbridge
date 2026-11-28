'use client';

import { Activity, ArrowRight, Braces, Check, ChevronRight, Clock, LockKeyhole, ShieldCheck, Workflow } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ActionBridgeLogo, ProviderIcon } from './ProviderIcon';

const chapters = [
  { id: 'workflows', nav: 'Workflows', title: 'Make your apps work together.', body: 'Turn an event or schedule into a sequence of actions.', icon: Workflow },
  { id: 'security', nav: 'Approvals', title: 'Decide what runs.', body: 'Review sensitive requests before allowing them to execute.', icon: ShieldCheck },
  { id: 'activity', nav: 'Activity', title: 'Stay on top of every run.', body: 'See what completed, what failed, and what needs review.', icon: Activity },
] as const;

const examples = [
  { name: 'GitHub to Slack', label: 'Issue notification', trigger: 'Issue opened', nodes: [{provider:'github',type:'Webhook',label:'New issue'},{provider:'transform',type:'Transform',label:'Format message'},{provider:'slack',type:'Action',label:'Notify channel'}] },
  { name: 'YouTube to Notion', label: 'Daily channel report', trigger: 'Daily at 08:00', nodes: [{provider:'youtube',type:'Read',label:'Fetch videos'},{provider:'transform',type:'Transform',label:'Build report'},{provider:'notion',type:'Action',label:'Create page'}] },
] as const;

function WorkflowPreview({ selected, setSelected }: { selected: 0|1; setSelected: (value: 0|1) => void }) {
  const example = examples[selected];
  return <figure className="ab-show-panel" aria-label="Illustrative workflow sequence">
    <div className="ab-show-panel-head"><div><span className="ab-show-kicker">Workflows / Builder</span><h3>{example.label}</h3></div><span className="ab-show-outline">Draft</span></div>
    <div className="ab-show-switch" role="group" aria-label="Example workflows">
      {examples.map((item,i)=><button key={item.name} type="button" aria-pressed={i===selected} onClick={()=>setSelected(i===0?0:1)}>{item.name}</button>)}
    </div>
    <div className="ab-show-canvas" key={selected}>
      <div className="ab-show-trigger"><Clock size={14}/>{example.trigger}</div>
      <div className="ab-show-nodes">
        {example.nodes.map((node,i)=><div className="ab-show-node-unit" key={node.label}><div className="ab-show-node"><div className="ab-show-node-icon">{node.provider==='transform'?<Braces size={24} strokeWidth={1.6}/>:<ProviderIcon provider={node.provider} className="h-7 w-7"/>}</div><small>{node.type}</small><strong>{node.label}</strong></div>{i<2&&<div className="ab-show-wire" aria-hidden="true"><ArrowRight size={15}/></div>}</div>)}
      </div>
      <div className="ab-show-consent"><ShieldCheck size={15}/> Automated writes require explicit consent.</div>
    </div>
    <figcaption>Illustrative workflow · No actions are executed</figcaption>
  </figure>;
}

function ApprovalsPreview() {
  return <figure className="ab-show-panel" aria-label="Illustrative access policy">
    <div className="ab-show-panel-head"><div><span className="ab-show-kicker">Approvals / Requests</span><h3>Action review</h3></div><span className="ab-show-outline">Example</span></div>
    <div className="ab-show-request">
      <div className="ab-show-request-top"><ProviderIcon provider="github" className="h-7 w-7"/><div><strong>Create issue</strong><small>GitHub · MCP client</small></div><span className="ab-show-status review"><Clock size={13}/> Pending</span></div>
      <dl className="ab-show-request-data"><div><dt>Repository</dt><dd>example/project</dd></div><div><dt>Title</dt><dd>Review integration setup</dd></div></dl>
      <div className="ab-show-request-note"><LockKeyhole size={15}/> Awaiting explicit approval</div>
    </div>
    <div className="ab-show-access"><span><Check size={14}/> Read access</span><span><ShieldCheck size={14}/> Scoped permissions</span></div>
    <figcaption>Illustrative request · No approval is submitted</figcaption>
  </figure>;
}

function ActivityPreview() {
  const rows = [
    {provider:'github', name:'List issues', source:'MCP client', state:'Completed', kind:'done'},
    {provider:'slack', name:'Send message', source:'Workflow', state:'Completed', kind:'done'},
    {provider:'notion', name:'Create page', source:'MCP client', state:'Denied', kind:'denied'},
  ];
  return <figure className="ab-show-panel" aria-label="Illustrative activity history">
    <div className="ab-show-panel-head"><div><span className="ab-show-kicker">Activity / Execution log</span><h3>Recent executions</h3></div><span className="ab-show-outline">Example</span></div>
    <div className="ab-show-log"><div className="ab-show-log-head"><span>Action</span><span>Outcome</span></div>
      {rows.map(row=><div className="ab-show-log-row" key={row.name}><ProviderIcon provider={row.provider} className="h-6 w-6"/><div><strong>{row.name}</strong><small>{row.source}</small></div><span className={'ab-show-status '+row.kind}>{row.kind==='done'?<Check size={13}/>:<LockKeyhole size={13}/>} {row.state}</span></div>)}
    </div>
    <figcaption>Illustrative history · Not live account data</figcaption>
  </figure>;
}

export function LandingFeatures() {
  const [active, setActive] = useState(0);
  const [selected, setSelected] = useState<0|1>(0);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!root.current) return;
    const nodes = Array.from(root.current.querySelectorAll<HTMLElement>('[data-chapter]'));
    const desktop = window.matchMedia('(min-width: 1024px) and (min-height: 741px)');
    let frame = 0;
    const update = () => {
      frame = 0;
      if (!desktop.matches) return;
      // Use viewport height, not percentage rootMargins (which resolve against
      // width). This remains stable on wide monitors and on reverse scrolling.
      const marker = Math.min(window.innerHeight * .35, 260);
      let index = 0;
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].getBoundingClientRect().top <= marker) index = i;
      }
      setActive(previous => previous === index ? previous : index);
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    desktop.addEventListener('change', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      desktop.removeEventListener('change', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  },[]);
  function panel(index:number) {
    return index===0?<WorkflowPreview selected={selected} setSelected={setSelected}/>:index===1?<ApprovalsPreview/>:<ActivityPreview/>;
  }
  return <div ref={root} id="platform" className="ab-showcase">
    <section className="ab-container ab-show-intro">
      <h2>One workspace.<br/>All your tools.</h2>
      <p>Connect, automate and manage access without switching between apps.</p>
    </section>
    <div className="ab-container ab-show-layout">
      <div className="ab-show-chapters">
        {chapters.map((chapter,i)=><section key={chapter.id} id={chapter.id} data-chapter={i} className="ab-show-chapter">
          <div className="ab-show-chapter-copy"><span className="ab-show-chapter-index">0{i+1} / {chapter.nav}</span><h3>{chapter.title}</h3><p>{chapter.body}</p></div>
          <div className="ab-show-mobile">{panel(i)}</div>
        </section>)}
      </div>
      <div className="ab-show-desktop">
        <div className="ab-show-window" aria-label="Illustrative ActionBridge workspace">
          <div className="ab-show-windowbar"><span><ActionBridgeLogo className="h-6 w-6"/> ActionBridge</span><span className="ab-show-window-label">Product preview</span></div>
          <div className="ab-show-window-body">
            <nav className="ab-show-navigation" aria-label="Product preview chapters">
              <span className="ab-show-nav-label">Workspace</span>
              {chapters.map((chapter,i)=><a key={chapter.id} href={'#'+chapter.id} aria-current={i===active?'location':undefined} onClick={()=>setActive(i)}><chapter.icon size={17} strokeWidth={1.7}/><span>{chapter.nav}</span>{i===active&&<ChevronRight size={13}/>}</a>)}
            </nav>
            <div className="ab-show-screen" key={active}>{panel(active)}</div>
          </div>
          <div className="ab-show-windowfoot"><span>0{active+1} / 03</span><div className="ab-show-progress" aria-hidden="true">{chapters.map((chapter,i)=><i key={chapter.id} className={i===active?'current':i<active?'past':''}/>)}</div><span>{chapters[active].nav}</span></div>
        </div>
      </div>
    </div>
    <section className="ab-show-trust">
      <div className="ab-container ab-show-trust-inner">
        <div><h2>Built around trust.</h2><p>Your connections, your permissions.</p></div>
        <div className="ab-show-trust-items"><div><LockKeyhole size={20} strokeWidth={1.6}/><span>Encrypted credentials</span></div><div><ShieldCheck size={20} strokeWidth={1.6}/><span>Scoped access</span></div><div><Activity size={20} strokeWidth={1.6}/><span>Execution history</span></div></div>
      </div>
    </section>
  </div>;
}
