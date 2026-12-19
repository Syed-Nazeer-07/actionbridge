'use client';

import { ArrowRight, ChevronDown, Code2, KeyRound, Plug, ShieldCheck, Terminal, Workflow, Clock, Check, Braces } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { ActionBridgeLogo, ProviderIcon } from './ProviderIcon';

const integrations = [
  {id:'github',name:'GitHub',category:'Development',description:'Connect repositories, issues and pull requests.',tools:[['List repositories','Read'],['Search issues','Read'],['Create issue','Write']]},
  {id:'slack',name:'Slack',category:'Communication',description:'Read conversations and send channel messages.',tools:[['List conversations','Read'],['Read messages','Read'],['Send message','Write']]},
  {id:'notion',name:'Notion',category:'Knowledge',description:'Find pages, query data sources and create content.',tools:[['Search pages','Read'],['Get page','Read'],['Create page','Write']]},
  {id:'google-calendar',name:'Google Calendar',category:'Scheduling',description:'Check availability and manage calendar events.',tools:[['List events','Read'],['Check availability','Read'],['Create event','Write']]},
  {id:'youtube',name:'YouTube',category:'Media',description:'Find videos, inspect statistics and manage content.',tools:[['Search videos','Read'],['Get statistics','Read'],['Update video','Write']]},
  {id:'discord',name:'Discord',category:'Communication',description:'Connect your own bot to explore servers and send approved channel notifications.',tools:[['List servers','Read'],['List text channels','Read'],['Send message','Write']]},
  {id:'todoist',name:'Todoist',category:'Productivity',description:'Organize projects and tasks with a personal token.',tools:[['List tasks','Read'],['Create task','Write'],['Complete task','Write']]},
  {id:'google-drive',name:'Google Drive',category:'Files',description:'Organize app-authorized files with limited OAuth access. Operator setup required.',tools:[['List accessible files','Read'],['Create folder','Write'],['Create text file','Write']]},
] as const;

export function IntegrationCatalog() {
  const [selected,setSelected]=useState(0);
  const item=integrations[selected];
  return <section className="ab-catalog" id="connections">
    <div className="ab-container">
      <div className="ab-product-heading"><div><span className="ab-product-label">Integrations</span><h2>Bring your apps<br className="hidden sm:block"/> into one place.</h2></div><p>Explore the capabilities of each supported provider.</p></div>
      <div className="ab-catalog-layout">
        <div className="ab-catalog-list" role="group" aria-label="Explore integrations">
          {integrations.map((provider,i)=><button key={provider.id} type="button" aria-pressed={i===selected} onClick={()=>setSelected(i)}><ProviderIcon provider={provider.id} className="h-7 w-7"/><span><strong>{provider.name}</strong><small>{provider.category}</small></span><ArrowRight size={16} strokeWidth={1.7}/></button>)}
        </div>
        <div className="ab-catalog-detail" key={item.id}>
          <div className="ab-catalog-top"><div className="ab-catalog-logo"><ProviderIcon provider={item.id} className="h-10 w-10"/></div><div><h3>{item.name}</h3><p>{item.description}</p></div></div>
          <div className="ab-catalog-tool-head"><span>Example tools</span><span>Access type</span></div>
          {item.tools.map(([name,type])=><div className="ab-catalog-tool" key={name}><span><Code2 size={16} strokeWidth={1.7}/>{name}</span><span className="ab-catalog-type">{type}</span></div>)}
          <div className="ab-catalog-bottom"><span>Available tools depend on granted permissions.</span><Link href="/auth?mode=signup">Connect an app <ArrowRight size={15}/></Link></div>
        </div>
      </div>
    </div>
  </section>;
}

export function ClientGateway() {
  return <section className="ab-access-simple" id="client-access">
    <div className="ab-container ab-access-inner">
      <div className="ab-access-copy"><h2>AI access, on your terms.</h2><p>Connect your AI clients. Choose what they can access.</p><a href="#security" className="ab-access-link">Explore permissions <ArrowRight size={16}/></a></div>
      <figure className="ab-access-visual" aria-label="AI access through ActionBridge">
        <div className="ab-access-route" aria-hidden="true">
          <div><Terminal size={25} strokeWidth={1.6}/><span>AI client</span></div>
          <span className="ab-access-wire"><i/></span>
          <div className="ab-access-core"><ActionBridgeLogo className="h-12 w-12"/><span>ActionBridge</span></div>
          <span className="ab-access-wire"><i/></span>
          <div><ShieldCheck size={29} strokeWidth={1.6}/><span>Permissions</span></div>
        </div>
        <figcaption>Scoped access. Approval when needed.</figcaption>
      </figure>
    </div>
  </section>;
}

const faqs = [
  ['What is ActionBridge?','A gateway for connecting supported apps to MCP clients and building deterministic workflows.'],
  ['Which apps can I connect?','GitHub, Slack, Notion, Google Calendar, YouTube, Discord, Todoist and Google Drive. Availability depends on setup, credentials and granted permissions.'],
  ['Do I need an AI model to run a workflow?','No. Workflow triggers, transforms, conditions and provider actions can run without an LLM.'],
  ['Can I control what an AI client does?','Yes. Configure endpoint permissions and scoped tokens. Sensitive actions may require explicit approval; automated writes require standing consent.'],
  ['Can I schedule workflows?','Yes. Manual runs, cron schedules and supported GitHub and Slack webhooks are available. Hosted scheduling depends on worker availability.'],
] as const;

export function GettingStarted() {
  return <>
    <section className="ab-container ab-start-guide" id="getting-started">
      <div className="ab-product-heading"><div><span className="ab-product-label">Getting started</span><h2>From setup<br className="hidden sm:block"/> to your first run.</h2></div><p>Three steps to make your tools work together.</p></div>
      <div className="ab-start-steps">
        {[{icon:Plug,title:'Connect',body:'Link a supported provider account.'},{icon:KeyRound,title:'Configure',body:'Set permissions and choose your workflow.'},{icon:Workflow,title:'Run',body:'Execute and review the outcome.'}].map((step,i)=><article key={step.title}><div className="ab-start-step-head"><step.icon size={25} strokeWidth={1.6}/><span>0{i+1}</span></div><h3>{step.title}</h3><p>{step.body}</p></article>)}
      </div>
    </section>
    <section id="questions" className="ab-questions"><div className="ab-container ab-questions-layout"><div><span className="ab-product-label">Questions</span><h2>Good to know.</h2><p>Everything you need before connecting.</p></div><div className="ab-faq">{faqs.map(([question,answer])=><details key={question}><summary>{question}<ChevronDown size={17}/></summary><p>{answer}</p></details>)}</div></div></section>
  </>;
}


const scenarios = [
  { title:'Engineering operations', description:'Send new GitHub issues to the team in Slack.', trigger:'GitHub webhook', input:'Issue opened', steps:[['github','Read issue'],['transform','Format issue details'],['slack','Send channel message']], result:'A message containing the issue title and link.', example:'#engineering · New issue: Review integration setup', condition:'Requires connected accounts, webhook configuration and write consent.' },
  { title:'Personal productivity', description:'Review a calendar change before an AI client makes it.', trigger:'MCP client', input:'Create calendar event', steps:[['google-calendar','Check availability'],['approval','Review requested event'],['google-calendar','Create event']], result:'A calendar event only after the required approval.', example:'Team sync · 10:00–10:30', condition:'Illustrative sequence; available permissions and approval rules apply.' },
  { title:'Creator reporting', description:'Collect channel metrics into a Notion report.', trigger:'Cron schedule', input:'Daily at 08:00', steps:[['youtube','Fetch video metrics'],['transform','Build report'],['notion','Create report page']], result:'A new report page for reviewing channel activity.', example:'Daily channel report · Example output', condition:'Requires configured connections, write consent and an available worker.' },
] as const;

export function WorkflowScenarios() {
  const [selected,setSelected]=useState(0);
  const item=scenarios[selected]!;
  return <section id="use-cases" className="ab-scenario-section">
    <div className="ab-container">
      <div className="ab-editorial-heading"><div><span>Workflow patterns</span><h2>From request to result.</h2></div><p>Explore three examples using the same connection, execution and approval system.</p></div>
      <div className="ab-scenario-shell">
        <div className="ab-scenario-list" role="group" aria-label="Workflow scenarios">
          {scenarios.map((scenario,i)=><button type="button" key={scenario.title} aria-pressed={selected===i} onClick={()=>setSelected(i)}><span className="ab-scenario-number">0{i+1}</span><span><strong>{scenario.title}</strong><small>{scenario.description}</small></span><ArrowRight size={16}/></button>)}
        </div>
        <figure className="ab-scenario-detail" aria-label={item.title+' example'}>
          <div className="ab-scenario-top"><div><span>TRIGGER / {item.trigger}</span><h3>{item.input}</h3></div><Clock size={19}/></div>
          <div className="ab-scenario-nodes">{item.steps.map(([provider,label],i)=><div className="ab-scenario-node" key={label}><div>{provider==='transform'?<Braces size={22}/>:provider==='approval'?<ShieldCheck size={22}/>:<ProviderIcon provider={provider} className="h-6 w-6"/>}<span><small>STEP 0{i+1}</small><strong>{label}</strong></span></div>{i<item.steps.length-1&&<ArrowRight className="ab-scenario-arrow" size={16}/>}</div>)}</div>
          <div className="ab-scenario-output"><Check size={18}/><div><strong>Expected result</strong><p>{item.result}</p><code>{item.example}</code></div></div>
          <figcaption>Illustrative sequence · {item.condition}</figcaption>
        </figure>
      </div>
    </div>
  </section>;
}
