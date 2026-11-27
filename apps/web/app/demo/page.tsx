'use client';

import { ArrowLeft, ChevronRight, CircleDot, GitBranch, Network, ShieldCheck, Terminal, Code2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { ActionBridgeLogo, ProviderBadge } from '@/components/ProviderIcon';
import { ProductFilm, ScrollStory } from '@/components/ProductFilm';

const examples = {
  request: {
    title: 'MCP client', detail: 'tools/call · github_create_issue', provider: 'github', action: 'GitHub action',
    result: 'Execute only after valid approval', status: 'Approval required', code: '{\n  "tool": "github_create_issue",\n  "approval": "required"\n}',
  },
  workflow: {
    title: 'GitHub webhook', detail: 'issues.opened · signed event', provider: 'slack', action: 'Slack notification',
    result: 'Authorized workflow write', status: 'Standing consent required', code: '{\n  "trigger": "issues.opened",\n  "step": "slack_send_message"\n}',
  },
} as const;


export default function DemoPage() {
  const [mode, setMode] = useState<keyof typeof examples>('request');
  const [showDetails, setShowDetails] = useState(false);
  const example = examples[mode];
  return <div className="ab-marketing ab-public min-h-screen">
    <header className="ab-public-header sticky top-0 z-30"><div className="ab-container flex items-center justify-between gap-4 py-4"><Link href="/" className="ab-brand flex items-center gap-2"><ActionBridgeLogo className="h-8 w-8"/> ActionBridge</Link><Link href="/" className="ab-secondary-button"><ArrowLeft size={15}/> Home</Link></div></header>
    <main>
      <section className="ab-container py-12 sm:py-16"><h1 className="ab-display">Product demo</h1><p className="mt-3 text-sm text-[var(--ab-muted-text)]">Explore a simulated request. No external actions are executed.</p><div className="ab-hero-film mt-8"><ProductFilm /></div></section>
      <section className="ab-section ab-inspector"><div className="ab-container ab-inspector-grid"><div><h2 className="ab-display">Request inspector</h2><p className="mt-3 text-sm text-[var(--ab-muted-text)]">Inspect example payloads and permission checks.</p></div><figure className="ab-console min-w-0" aria-label="Interactive execution example">
              <figcaption className="ab-console-header"><span className="flex items-center gap-2 font-medium"><Network size={16} className="text-indigo-300" /> Execution inspector</span><span className="text-[11px] text-slate-400">Illustrative example</span></figcaption>
              <div className="ab-console-body">
                <div className="ab-console-switch" role="group" aria-label="Example type">
                  <button type="button" aria-pressed={mode === 'request'} onClick={() => { setMode('request'); setShowDetails(false); }}>MCP request</button>
                  <button type="button" aria-pressed={mode === 'workflow'} onClick={() => { setMode('workflow'); setShowDetails(false); }}>Workflow run</button>
                </div>
                <div key={mode} className="ab-example-flow ab-enter">
                  <div className="ab-flow-node"><div className="ab-node-icon">{mode === 'request' ? <Terminal size={19} /> : <GitBranch size={19} />}</div><div className="min-w-0 flex-1"><p className="text-sm font-semibold">{example.title}</p><p className="mt-1 break-words font-mono text-[11px] text-slate-400">{example.detail}</p></div><span className="ab-node-number">01</span></div>
                  <div className="ab-flow-connector" aria-hidden="true"><span /></div>
                  <div className="ab-flow-gateway"><div className="flex items-center gap-3"><ActionBridgeLogo className="h-10 w-10 shrink-0" /><div><p className="text-sm font-semibold">ActionBridge gateway</p><p className="mt-1 text-xs text-slate-300">Identity · scope · tool policy</p></div><span className="ab-node-number ml-auto">02</span></div><div className="ab-flow-approval"><ShieldCheck size={15} className="shrink-0" /> {example.status}</div></div>
                  <div className="ab-flow-connector" aria-hidden="true"><span /></div>
                  <div className="ab-flow-node"><ProviderBadge provider={example.provider} size="sm" /><div className="min-w-0 flex-1"><p className="text-sm font-semibold">{example.action}</p><p className="mt-1 text-xs text-slate-400">{example.result}</p></div><CircleDot size={15} className="shrink-0 text-slate-400" /></div>
                </div>
                <button type="button" className="ab-example-detail" aria-expanded={showDetails} onClick={() => setShowDetails(v => !v)}><Code2 size={15} /> {showDetails ? 'Hide example payload' : 'Inspect example payload'} <ChevronRight size={15} className={showDetails ? 'rotate-90' : ''} /></button>
                {showDetails && <pre className="ab-example-code">{example.code}</pre>}
                <p className="mt-3 text-[11px] leading-relaxed text-slate-400">Demonstration only. No external request is executed.</p>
              </div>
            </figure></div></section>
      <ScrollStory />
    </main>
  </div>;
}
