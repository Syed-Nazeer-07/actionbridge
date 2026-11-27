'use client';

import { ArrowDown, ArrowRight, Check, Clock, LockKeyhole, ShieldCheck, Workflow } from 'lucide-react';
import { useState } from 'react';
import Link from 'next/link';
import { ActionBridgeLogo, ProviderIcon } from './ProviderIcon';

const workflows = [
  { id: 'issues', name: 'Issue to message', from: 'github', to: 'slack', trigger: 'New issue', step: 'Format message', action: 'Notify channel' },
  { id: 'events', name: 'Event to page', from: 'google-calendar', to: 'notion', trigger: 'Calendar event', step: 'Prepare details', action: 'Create page' },
] as const;

export function LandingFeatures() {
  const [selected, setSelected] = useState<0 | 1>(0);
  const w = workflows[selected];
  return <div className="ab-landing-features">
    <section className="ab-feature-story ab-scroll-reveal" id="workflows">
      <div className="ab-feature-copy"><h2>Workflows that work together.</h2><p>Connect a trigger to an action. Let the routine tasks run.</p><Link href="/register" className="ab-feature-link">Build a workflow <ArrowRight size={16}/></Link></div>
      <figure className="ab-feature-visual ab-workflow-visual" aria-label="Illustrative workflow sequence">
        <div className="ab-visual-bar"><span><Workflow size={16}/> Workflow</span><span className="ab-example-label">Example</span></div>
        <div className="ab-visual-tabs" role="group" aria-label="Example workflows">{workflows.map((item,i)=><button type="button" key={item.id} aria-pressed={i===selected} onClick={()=>setSelected(i===0?0:1)}>{item.name}</button>)}</div>
        <div key={w.id} className="ab-visual-flow ab-enter">
          <div className="ab-visual-node"><ProviderIcon provider={w.from} className="h-7 w-7"/><div><small>Trigger</small><strong>{w.trigger}</strong></div></div>
          <div className="ab-visual-connector"><ArrowDown size={16}/></div>
          <div className="ab-visual-node"><ActionBridgeLogo className="h-8 w-8"/><div><small>Transform</small><strong>{w.step}</strong></div></div>
          <div className="ab-visual-connector"><ArrowDown size={16}/></div>
          <div className="ab-visual-node"><ProviderIcon provider={w.to} className="h-7 w-7"/><div><small>Action</small><strong>{w.action}</strong></div></div>
        </div>
      </figure>
    </section>
    <section id="security" className="ab-feature-story ab-feature-reverse ab-scroll-reveal">
      <div className="ab-feature-copy"><h2>Control every action.</h2><p>Decide what your AI clients can access and which actions need approval.</p><Link href="/register" className="ab-feature-link">Configure access <ArrowRight size={16}/></Link></div>
      <figure className="ab-feature-visual ab-policy-visual" aria-label="Illustrative access policy">
        <div className="ab-visual-bar"><span><ShieldCheck size={16}/> Access policy</span><span className="ab-example-label">Example</span></div>
        <div className="ab-policy-client"><div className="ab-policy-mark"><ActionBridgeLogo className="h-9 w-9"/></div><div><strong>MCP client</strong><small>Scoped permissions</small></div></div>
        <div className="ab-policy-row"><span>Read repositories</span><span className="ab-policy-allow"><Check size={14}/> Allowed</span></div>
        <div className="ab-policy-row"><span>Create issue</span><span className="ab-policy-review"><Clock size={14}/> Approval</span></div>
        <div className="ab-policy-row"><span>Delete repository</span><span className="ab-policy-block"><LockKeyhole size={14}/> Blocked</span></div>
      </figure>
    </section>
    <section className="ab-feature-story ab-scroll-reveal" id="activity">
      <div className="ab-feature-copy"><h2>Know what happened.</h2><p>Follow your workflow runs and review their outcomes.</p><Link href="/register" className="ab-feature-link">Open your workspace <ArrowRight size={16}/></Link></div>
      <figure className="ab-feature-visual ab-history-visual" aria-label="Illustrative activity history">
        <div className="ab-visual-bar"><span>Activity</span><span className="ab-example-label">Example</span></div>
        {[['github','Issue retrieved','Completed'],['slack','Message sent','Completed'],['notion','Page creation','Awaiting approval']].map(([id,label,status])=><div className="ab-history-row" key={id}><ProviderIcon provider={id} className="h-6 w-6"/><strong>{label}</strong><span className={status==='Completed'?'ab-policy-allow':'ab-policy-review'}>{status}</span></div>)}
      </figure>
    </section>
  </div>;
}
