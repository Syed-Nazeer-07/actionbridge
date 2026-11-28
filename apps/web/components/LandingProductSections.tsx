'use client';

import { ArrowRight, Check, ChevronDown, Code2, KeyRound, Plug, ShieldCheck, Terminal, Workflow } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { ActionBridgeLogo, ProviderIcon } from './ProviderIcon';

const integrations = [
  {id:'github',name:'GitHub',category:'Development',description:'Connect repositories, issues and pull requests.',tools:[['List repositories','Read'],['Search issues','Read'],['Create issue','Write']]},
  {id:'slack',name:'Slack',category:'Communication',description:'Read conversations and send channel messages.',tools:[['List conversations','Read'],['Read messages','Read'],['Send message','Write']]},
  {id:'notion',name:'Notion',category:'Knowledge',description:'Find pages, query data sources and create content.',tools:[['Search pages','Read'],['Get page','Read'],['Create page','Write']]},
  {id:'google-calendar',name:'Google Calendar',category:'Scheduling',description:'Check availability and manage calendar events.',tools:[['List events','Read'],['Check availability','Read'],['Create event','Write']]},
  {id:'youtube',name:'YouTube',category:'Media',description:'Find videos, inspect statistics and manage content.',tools:[['Search videos','Read'],['Get statistics','Read'],['Update video','Write']]},
] as const;

const requests = [
  {label:'Read',title:'List repositories',tool:'github_list_repositories',scope:'mcp:read',outcome:'Read permitted',message:'With a connected account and sufficient provider permissions.'},
  {label:'Write',title:'Create an issue',tool:'github_create_issue',scope:'mcp:write',outcome:'Approval required',message:'Example policy requiring approval for writes.'},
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
          <div className="ab-catalog-bottom"><span>Available tools depend on granted permissions.</span><Link href="/register">Connect an app <ArrowRight size={15}/></Link></div>
        </div>
      </div>
    </div>
  </section>;
}

export function ClientGateway() {
  const [selected,setSelected]=useState<0|1>(0);
  const request=requests[selected];
  return <section className="ab-gateway" id="client-access">
    <div className="ab-container ab-gateway-inner">
      <div className="ab-gateway-copy"><span className="ab-product-label">MCP client access</span><h2>Your AI.<br/>Your permissions.</h2><p>Connect compatible AI clients to an authenticated endpoint. Keep access scoped to the tools they need.</p><div className="ab-gateway-points"><span><Check size={16}/> Streamable HTTP</span><span><Check size={16}/> Scoped access tokens</span><span><Check size={16}/> OAuth 2.1</span></div><Link href="/register" className="ab-gateway-link">Set up your endpoint <ArrowRight size={16}/></Link></div>
      <figure className="ab-gateway-visual" aria-label="Illustrative MCP request">
        <div className="ab-gateway-bar"><span><Terminal size={17}/> MCP request</span><span>Example</span></div>
        <div className="ab-gateway-route" aria-hidden="true"><div><Terminal size={24} strokeWidth={1.6}/><small>AI client</small></div><i/><div className="ab-gateway-core"><ActionBridgeLogo className="h-10 w-10"/><small>Gateway</small></div><i/><div><ProviderIcon provider="github" className="h-7 w-7"/><small>GitHub</small></div></div>
        <div className="ab-gateway-toggle" role="group" aria-label="Example request type">{requests.map((req,i)=><button key={req.label} type="button" aria-pressed={selected===i} onClick={()=>setSelected(i===0?0:1)}>{req.label} request</button>)}</div>
        <div className="ab-gateway-request" key={request.tool}><div><span>Tool</span><code>{request.tool}</code></div><div><span>Token scope</span><code>{request.scope}</code></div><div className="ab-gateway-result"><span>{selected===0?<Check size={16}/>:<ShieldCheck size={16}/>} {request.outcome}</span><small>{request.message}</small></div></div>
        <figcaption>Illustrative policy · No requests are sent</figcaption>
      </figure>
    </div>
  </section>;
}

const faqs = [
  ['What is ActionBridge?','A gateway for connecting supported apps to MCP clients and building deterministic workflows.'],
  ['Which apps can I connect?','GitHub, Slack, Notion, Google Calendar and YouTube. Available actions depend on provider credentials and granted scopes.'],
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
