'use client';

import { ArrowRight, Check, Clock, LockKeyhole, ShieldCheck, Workflow } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ActionBridgeLogo, ProviderIcon } from './ProviderIcon';

const workflows = [
  { name: 'GitHub to Slack', from: 'github', to: 'slack', trigger: 'New issue', step: 'Format message', action: 'Notify channel' },
  { name: 'Calendar to Notion', from: 'google-calendar', to: 'notion', trigger: 'Calendar event', step: 'Prepare details', action: 'Create page' },
] as const;

export function LandingFeatures() {
  const root = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<0 | 1>(0);
  const w = workflows[selected];
  useEffect(() => {
    const node = root.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.setAttribute('data-entered', 'true');
          observer.unobserve(entry.target);
        }
      }
    }, { threshold: .18 });
    node.querySelectorAll('[data-scene]').forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, []);
  return <div ref={root} className="ab-product-story" id="platform">
    <section className="ab-container ab-story-scene ab-story-workflow" data-scene="">
      <div className="ab-scene-heading"><span className="ab-scene-number">01 / AUTOMATION</span><h2>From trigger to action.</h2><p>Build workflows between the apps you already use.</p></div>
      <figure className="ab-scene-flow" aria-label="Illustrative workflow sequence">
        <div className="ab-scene-flow-top"><span className="ab-scene-flow-title"><Workflow size={17}/> Workflow</span><div className="ab-scene-options" role="group" aria-label="Example workflows">{workflows.map((item,i)=><button key={item.name} type="button" aria-pressed={i===selected} onClick={()=>setSelected(i===0?0:1)}>{item.name}</button>)}</div></div>
        <div className="ab-scene-pipeline" key={w.name}>
          <div className="ab-scene-node"><div className="ab-scene-symbol"><ProviderIcon provider={w.from} className="h-9 w-9"/></div><div><small>Trigger</small><strong>{w.trigger}</strong></div></div>
          <div className="ab-scene-wire" aria-hidden="true"><span/></div>
          <div className="ab-scene-node ab-scene-node-center"><div className="ab-scene-symbol"><ActionBridgeLogo className="h-12 w-12"/></div><div><small>Transform</small><strong>{w.step}</strong></div></div>
          <div className="ab-scene-wire" aria-hidden="true"><span/></div>
          <div className="ab-scene-node"><div className="ab-scene-symbol"><ProviderIcon provider={w.to} className="h-9 w-9"/></div><div><small>Action</small><strong>{w.action}</strong></div></div>
        </div>
        <figcaption>Illustrative workflow</figcaption>
      </figure>
    </section>

    <section id="security" className="ab-scene-security" data-scene="">
      <div className="ab-container ab-security-inner">
        <div className="ab-scene-heading"><span className="ab-scene-number">02 / ACCESS CONTROL</span><h2>You're in control.</h2><p>Choose what your AI clients can do. Review sensitive actions before they run.</p></div>
        <figure className="ab-security-visual" aria-label="Illustrative access policy">
          <div className="ab-permission-source"><ActionBridgeLogo className="h-12 w-12"/><span>MCP client</span><ShieldCheck size={19} strokeWidth={1.6}/></div>
          <div className="ab-permission-branch" aria-hidden="true"><svg viewBox="0 0 320 52" preserveAspectRatio="none"><path d="M160 0 V20 H52 V52 M160 20 V52 M160 20 H268 V52"/></svg></div>
          <div className="ab-permission-results">
            <div><div className="ab-permission-icon allow"><Check size={24} strokeWidth={1.7}/></div><strong>Allowed</strong><small>Read repositories</small></div>
            <div><div className="ab-permission-icon review"><Clock size={24} strokeWidth={1.7}/></div><strong>Approval</strong><small>Create issue</small></div>
            <div><div className="ab-permission-icon block"><LockKeyhole size={24} strokeWidth={1.7}/></div><strong>Blocked</strong><small>Delete repository</small></div>
          </div>
          <figcaption>Illustrative access policy</figcaption>
        </figure>
      </div>
    </section>

    <section className="ab-container ab-story-scene ab-story-activity" id="activity" data-scene="">
      <div className="ab-scene-heading"><span className="ab-scene-number">03 / ACTIVITY</span><h2>See the full picture.</h2><p>Track execution results and actions that need your attention.</p></div>
      <figure className="ab-scene-history" aria-label="Illustrative activity history">
        <div className="ab-history-track" aria-hidden="true"/>
        {[['github','Issue retrieved','Completed'],['slack','Message sent','Completed'],['notion','Page creation','Awaiting approval']].map(([id,label,status],i)=><div className="ab-history-event" key={id} style={{'--event-delay':(i*130)+'ms'} as React.CSSProperties}><div className="ab-history-dot"/><div className="ab-history-provider"><ProviderIcon provider={id} className="h-7 w-7"/></div><div className="ab-history-content"><strong>{label}</strong><span className={status==='Completed'?'ab-policy-allow':'ab-policy-review'}>{status==='Completed'?<Check size={13}/>:<Clock size={13}/>} {status}</span></div></div>)}
        <figcaption>Illustrative activity</figcaption>
      </figure>
    </section>
  </div>;
}
