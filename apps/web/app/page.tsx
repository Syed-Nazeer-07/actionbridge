'use client';

import { ArrowRight, ArrowDown, Check, ChevronRight, CircleDot, GitBranch, LockKeyhole, Moon, Network, ShieldCheck, Sun, Terminal, Workflow, Activity, Code2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ActionBridgeLogo, ProviderBadge } from '@/components/ProviderIcon';
import { useTheme } from '@/components/ThemeProvider';
import { apiFetch } from '@/lib/api';
import { ProductFilm, ScrollStory } from '@/components/ProductFilm';

const providers = [
  { id: 'github', name: 'GitHub', description: 'Issues, pull requests and repositories' },
  { id: 'slack', name: 'Slack', description: 'Messages, channels and threads' },
  { id: 'notion', name: 'Notion', description: 'Pages and data sources' },
  { id: 'google-calendar', name: 'Google Calendar', description: 'Events and availability' },
  { id: 'youtube', name: 'YouTube', description: 'Videos and analytics' },
];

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

export default function HomePage() {
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();
  const [mode, setMode] = useState<keyof typeof examples>('request');
  const [showDetails, setShowDetails] = useState(false);
  const example = examples[mode];
  useEffect(() => {
    let active = true;
    apiFetch('/api/auth/me').then(() => { if (active) router.replace('/overview'); }).catch(() => undefined);
    return () => { active = false; };
  }, [router]);
  return (
    <div className="ab-marketing ab-public ab-cinematic min-h-screen">
      <a href="#public-content" className="ab-skip">Skip to content</a>
      <header className="ab-public-header sticky top-0 z-30">
        <div className="ab-container flex flex-wrap items-center justify-between gap-x-5 gap-y-3 py-3.5">
          <Link href="/" className="ab-brand flex items-center gap-2.5" aria-label="ActionBridge home"><ActionBridgeLogo className="h-9 w-9 shrink-0" /><span>ActionBridge</span></Link>
          <nav aria-label="Product navigation" className="order-last flex w-full items-center gap-5 overflow-x-auto text-xs sm:order-none sm:w-auto sm:text-sm">
            <a href="#platform">Platform</a><a href="#inspector">Inspector</a><a href="#integrations">Integrations</a><a href="#security">Security</a>
          </nav>
          <div className="flex shrink-0 items-center gap-3">
            <button type="button" aria-label="Toggle theme" onClick={toggleTheme} className="ab-icon-button">{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}</button>
            <Link href="/login" className="text-sm font-semibold hover:underline">Sign in</Link>
            <Link href="/register" className="ab-primary-button hidden lg:inline-flex">Create account <ArrowRight size={15} aria-hidden="true" /></Link>
          </div>
        </div>
      </header>
      <main id="public-content">
        <section className="ab-hero"><div className="ab-orbit" aria-hidden="true"><i/><i/><i/></div>
          <div className="ab-container ab-hero-layout">
            <div className="ab-hero-intro ab-enter min-w-0">
              <p className="ab-hero-kicker"><span className="ab-live-dot" /> Universal MCP Integration</p>
              <h1><span>Connect your tools.</span>{' '}<span className="ab-headline-accent">Stay in control.</span></h1>
              <p className="ab-hero-copy">A programmable gateway for tools, AI clients and automated workflows. Every request has a permission boundary. Every execution has a trace.</p>
              <div className="ab-hero-actions mt-8 flex flex-wrap items-center gap-3"><Link href="/register" className="ab-primary-button ab-hero-cta">Create account <ArrowRight size={18} aria-hidden="true" /></Link><a href="#platform" className="ab-secondary-button ab-hero-cta">Explore the platform <ArrowDown size={16} aria-hidden="true" /></a></div>
              <div className="ab-protocol-strip mt-7 flex flex-wrap gap-x-5 gap-y-2 text-xs text-[var(--ab-muted-text)]"><span className="flex items-center gap-1.5"><Check size={14} className="text-[var(--ab-accent)]" /> Streamable HTTP</span><span className="flex items-center gap-1.5"><Check size={14} className="text-[var(--ab-accent)]" /> OAuth 2.1 + PKCE</span><span className="flex items-center gap-1.5"><Check size={14} className="text-[var(--ab-accent)]" /> No LLM required for workflows</span></div>
            </div>
            <div className="ab-hero-film ab-enter ab-enter-late"><ProductFilm /></div>
          </div>
        </section>
        <ScrollStory />
        <section id="inspector" className="ab-section ab-inspector"><div className="ab-container ab-inspector-grid"><div><p className="ab-eyebrow">Developer experience</p><h2 className="ab-display mt-3">Inspect the request. Understand the boundary.</h2><p className="ab-hero-copy">Explore example payloads and permissions without executing a provider action.</p></div><figure className="ab-console min-w-0" aria-label="Interactive execution example">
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
            </figure>
          </div>

        </section>

        <section id="integrations" className="ab-section ab-section-line">
          <div className="ab-container ab-scroll-reveal">
            <div className="ab-section-heading"><div><p className="ab-eyebrow">Provider catalog</p><h2>Five supported integrations</h2></div><p>Bring the tools you already use under a single permission model.</p></div>
            <div className="ab-integration-directory mt-7 grid sm:grid-cols-2 lg:grid-cols-5">{providers.map(p => <article key={p.id} className="ab-provider-card"><ProviderBadge provider={p.id} /><h3 className="mt-4 text-sm font-semibold">{p.name}</h3><p className="mt-1.5 text-xs leading-relaxed text-[var(--ab-muted-text)]">{p.description}</p></article>)}</div>
          </div>
        </section>
        <section id="platform" className="ab-section">
          <div className="ab-container">
            <div className="ab-section-heading ab-scroll-reveal"><div><p className="ab-eyebrow">The control plane</p><h2>From connection to execution,<br className="hidden sm:block" /> one workspace.</h2></div><p>Built for developers who want predictable, auditable integrations rather than opaque autonomous actions.</p></div>
            <div className="ab-feature-directory mt-9 grid lg:grid-cols-3 ab-scroll-reveal">
              {[{ icon: Network, number:'01', title:'Connect accounts', body:'Use supported OAuth flows or provider tokens. Review connection state, granted scopes and available tools.' },{ icon: ShieldCheck, number:'02', title:'Define the boundary', body:'Configure MCP permissions, issue scoped client tokens and review exact-action approval requests.' },{ icon: Workflow, number:'03', title:'Build and monitor', body:'Compose triggers, transforms, conditions and actions. Preview deterministic steps and review run history.' }].map(item => <article key={item.number} className="ab-feature-card"><div className="flex items-center justify-between"><span className="ab-feature-icon"><item.icon size={23} /></span><span className="font-mono text-xs text-[var(--ab-muted-text)]">/{item.number}</span></div><h3 className="mt-9 text-xl font-semibold tracking-tight">{item.title}</h3><p className="mt-3 text-sm leading-relaxed text-[var(--ab-muted-text)]">{item.body}</p></article>)}
            </div>
            <div className="ab-studio ab-scroll-reveal">
              <div className="ab-studio-copy"><p className="ab-eyebrow">Workflow studio</p><h3>Automate the predictable.</h3><p>Compose a sequence of steps without a paid model dependency. Preview deterministic transforms and conditions before reaching a provider action.</p><Link href="/register" className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--ab-accent)] hover:underline">Start building <ArrowRight size={16} /></Link></div>
              <div className="ab-studio-board" aria-label="Example workflow"><div className="flex items-center justify-between border-b border-[var(--ab-border)] px-4 py-3 text-xs"><span className="flex items-center gap-2 font-semibold"><Workflow size={14} /> Issue notification</span><span className="text-[var(--ab-muted-text)]">Example</span></div><div className="space-y-2 p-4">{[{label:'GitHub issue webhook',detail:'Trigger',icon:GitBranch},{label:'Format event payload',detail:'Transform',icon:Code2},{label:'Check event conditions',detail:'Condition',icon:GitBranch},{label:'Send Slack notification',detail:'Authorized write',icon:ShieldCheck}].map((step,index) => <div key={step.label} className="ab-studio-step"><step.icon size={17} className="shrink-0 text-[var(--ab-accent)]" /><div className="min-w-0 flex-1"><p className="text-sm font-medium">{step.label}</p><p className="text-xs text-[var(--ab-muted-text)]">{step.detail}</p></div><span className="font-mono text-xs text-[var(--ab-muted-text)]">0{index+1}</span></div>)}</div></div>
            </div>
          </div>
        </section>
        <section id="security" className="ab-section ab-section-line">
          <div className="ab-container ab-scroll-reveal grid gap-9 lg:grid-cols-[.8fr_1.2fr]">
            <div><p className="ab-eyebrow">Security model</p><h2 className="ab-display mt-4">Permission is part of the workflow.</h2><p className="mt-4 max-w-md text-sm leading-relaxed text-[var(--ab-muted-text)]">Authorization, execution and recovery are distinct. External actions aren't always reversible, and interrupted runs may need manual review.</p></div>
            <div className="ab-security-directory grid sm:grid-cols-2">{[{icon:LockKeyhole,title:'Credential encryption',body:'Tenant-bound AES-256-GCM encryption for provider credentials.'},{icon:ShieldCheck,title:'Action approval',body:'One-time, argument-bound approval for sensitive interactive requests.'},{icon:CircleDot,title:'Automation consent',body:'Non-destructive workflow writes require explicit standing consent.'},{icon:Activity,title:'Execution review',body:'Persisted run history helps investigate uncertain external effects.'}].map(item => <article key={item.title} className="ab-feature-card p-5"><item.icon size={20} className="text-[var(--ab-accent)]" /><h3 className="mt-4 text-sm font-semibold">{item.title}</h3><p className="mt-2 text-sm leading-relaxed text-[var(--ab-muted-text)]">{item.body}</p></article>)}</div>
          </div>
        </section>
        <section className="ab-container py-14 sm:py-20"><div className="ab-cta-panel ab-scroll-reveal"><div><p className="text-xs font-medium uppercase tracking-[.16em] text-indigo-200">Your tools. Your rules.</p><h2 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Put your tools to work.</h2><p className="mt-3 text-sm text-slate-300">Create a workspace and configure your first integration.</p></div><Link href="/register" className="ab-cta-light">Create account <ChevronRight size={17} aria-hidden="true" /></Link></div></section>
      </main>
      <footer className="ab-section-line"><div className="ab-container flex flex-wrap items-center justify-between gap-5 py-7 text-xs text-[var(--ab-muted-text)]"><span className="flex items-center gap-2 font-semibold"><ActionBridgeLogo className="h-7 w-7" /> ActionBridge</span><nav className="flex flex-wrap gap-5" aria-label="Footer"><a href="#platform">Platform</a><a href="#security">Security</a><Link href="/login">Sign in</Link></nav><span>Integration & automation control plane</span></div></footer>
    </div>
  );
}
