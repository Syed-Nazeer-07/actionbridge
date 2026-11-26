'use client';

import { ArrowRight, ArrowDown, Check, ChevronRight, CircleDot, GitBranch, LockKeyhole, Moon, Network, ShieldCheck, Sun, Terminal, Workflow } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { ActionBridgeLogo, ProviderBadge } from '@/components/ProviderIcon';
import { useTheme } from '@/components/ThemeProvider';
import { apiFetch } from '@/lib/api';

const providers = [
  { id: 'github', name: 'GitHub', description: 'Issues, pull requests and repositories' },
  { id: 'slack', name: 'Slack', description: 'Messages, channels and threads' },
  { id: 'notion', name: 'Notion', description: 'Pages and data sources' },
  { id: 'google-calendar', name: 'Google Calendar', description: 'Events and availability' },
  { id: 'youtube', name: 'YouTube', description: 'Videos and analytics' },
];

export default function HomePage() {
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();
  useEffect(() => {
    let active = true;
    apiFetch('/api/auth/me').then(() => { if (active) router.replace('/overview'); }).catch(() => undefined);
    return () => { active = false; };
  }, [router]);

  return (
    <div className="ab-marketing min-h-screen">
      <header className="sticky top-0 z-30 border-b border-[var(--ab-border)] bg-[var(--ab-surface)]">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-4 sm:px-8">
          <Link href="/" className="flex min-w-0 items-center gap-2 font-semibold tracking-tight" aria-label="ActionBridge home"><ActionBridgeLogo className="h-8 w-8 shrink-0" /><span>ActionBridge</span></Link>
          <nav aria-label="Product navigation" className="hidden items-center gap-7 text-sm text-[var(--ab-muted-text)] md:flex">
            <a href="#platform" className="hover:text-[var(--ab-text)]">Platform</a><a href="#integrations" className="hover:text-[var(--ab-text)]">Integrations</a><a href="#security" className="hover:text-[var(--ab-text)]">Security</a>
          </nav>
          <div className="flex shrink-0 items-center gap-2 sm:gap-4">
            <button type="button" aria-label="Toggle theme" onClick={toggleTheme} className="ab-icon-button">{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}</button>
            <Link href="/login" className="text-sm font-medium hover:underline">Sign in</Link>
            <Link href="/register" className="ab-primary-button hidden sm:inline-flex">Create account <ArrowRight size={15} /></Link>
          </div>
        </div>
      </header>
      <main id="public-content">
        <section className="mx-auto grid max-w-7xl items-center gap-10 px-4 py-14 sm:px-8 sm:py-20 lg:grid-cols-[1fr_1fr] lg:gap-16 lg:py-28">
          <div className="min-w-0">
            <p className="ab-eyebrow flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-indigo-500" /> Universal MCP Integration</p>
            <h1 className="mt-6 max-w-2xl text-[clamp(2.65rem,5.3vw,4.85rem)] leading-[1.06] font-semibold tracking-[-0.055em]">Connect your tools.<br /><span className="text-[var(--ab-accent)]">Stay in control.</span></h1>
            <p className="mt-6 max-w-xl text-base leading-relaxed text-[var(--ab-muted-text)] sm:text-lg">One authenticated gateway for MCP clients and deterministic workflows. Connect your provider accounts, control access to individual tools, and review sensitive actions before they run.</p>
            <div className="mt-8 flex flex-wrap items-center gap-3"><Link href="/register" className="ab-primary-button">Create account <ArrowRight size={17} /></Link><a href="#platform" className="ab-secondary-button">Explore the platform <ArrowDown size={16} /></a></div>
            <div className="mt-7 flex flex-wrap gap-x-5 gap-y-2 text-xs text-[var(--ab-muted-text)]"><span className="flex items-center gap-1.5"><Check size={14} className="text-indigo-500" /> Streamable HTTP</span><span className="flex items-center gap-1.5"><Check size={14} className="text-indigo-500" /> OAuth 2.1 + PKCE</span><span className="flex items-center gap-1.5"><Check size={14} className="text-indigo-500" /> No LLM required for workflows</span></div>
          </div>
          <figure className="ab-preview min-w-0 overflow-hidden rounded-2xl border border-[#2b3345] bg-[#111827] text-[#e5eaf3] shadow-xl">
            <figcaption className="flex items-center justify-between gap-2 border-b border-[#303849] px-5 py-4 text-xs"><span className="flex items-center gap-2 font-medium"><Network size={16} className="text-indigo-300" /> Execution path</span><span className="text-[#a9b4c7]">Illustrative example</span></figcaption>
            <div className="space-y-3 p-4 sm:p-6">
              <div className="flex items-center gap-3 rounded-xl border border-[#384257] bg-[#1a2434] p-4"><div className="rounded-lg bg-[#263347] p-2"><Terminal size={19} /></div><div className="min-w-0 flex-1"><p className="text-sm font-medium">MCP client</p><p className="mt-1 break-all font-mono text-[11px] text-[#a9b4c7]">tools/call · github_create_issue</p></div><span className="text-xs text-[#b7c5dc]">01</span></div>
              <div className="flex justify-center text-[#8291ad]"><ArrowDown size={18} /></div>
              <div className="rounded-xl border border-[#6b6eea] bg-[#262a4b] p-4"><div className="flex items-center gap-3"><ActionBridgeLogo className="h-9 w-9" /><div><p className="text-sm font-semibold">ActionBridge gateway</p><p className="mt-1 text-xs text-[#bdc5ed]">Identity · provider scope · tool policy</p></div></div><div className="mt-4 flex items-center gap-2 rounded-lg border border-[#826631] bg-[#392f20] px-3 py-2 text-xs text-[#f4cf8c]"><ShieldCheck size={15} /> Approval required for this request</div></div>
              <div className="flex justify-center text-[#8291ad]"><ArrowDown size={18} /></div>
              <div className="flex items-center gap-3 rounded-xl border border-[#384257] bg-[#1a2434] p-4"><div className="flex h-9 w-9 items-center justify-center rounded-lg bg-white"><ProviderBadge provider="github" size="sm" /></div><div className="min-w-0 flex-1"><p className="text-sm font-medium">GitHub action</p><p className="mt-1 text-xs text-[#a9b4c7]">Execute only after valid approval</p></div><CircleDot size={15} className="text-[#a9b4c7]" /></div>
              <p className="pt-2 text-xs leading-relaxed text-[#a9b4c7]">Example only. Actual actions, permissions and outcomes depend on the connected account and configured policies.</p>
            </div>
          </figure>
        </section>
        <section id="integrations" className="scroll-mt-24 border-y border-[var(--ab-border)] bg-[var(--ab-surface)]">
          <div className="mx-auto max-w-7xl px-4 py-10 sm:px-8"><div className="flex flex-wrap items-end justify-between gap-3"><div><p className="ab-eyebrow">Provider catalog</p><h2 className="mt-2 text-2xl font-semibold tracking-tight">Five supported integrations</h2></div><span className="text-sm text-[var(--ab-muted-text)]">Connect accounts with provider-specific permissions</span></div>
            <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">{providers.map((p) => <div key={p.id} className="ab-panel flex items-start gap-3 p-4 lg:flex-col"><ProviderBadge provider={p.id} /><div className="min-w-0"><h3 className="text-sm font-semibold">{p.name}</h3><p className="mt-1 text-xs leading-relaxed text-[var(--ab-muted-text)]">{p.description}</p></div></div>)}</div>
          </div>
        </section>
        <section id="platform" className="mx-auto max-w-7xl scroll-mt-24 px-4 py-16 sm:px-8 sm:py-24">
          <p className="ab-eyebrow">The control plane</p><h2 className="mt-3 max-w-2xl text-3xl font-semibold tracking-[-0.035em] sm:text-4xl">From connection to execution, one workspace.</h2>
          <div className="mt-9 grid gap-5 lg:grid-cols-3">
            {[{ icon: Network, number:'01', title:'Connect accounts', body:'Use supported OAuth flows or provider tokens. Review connection state, granted scopes and available tools.' },{ icon: ShieldCheck, number:'02', title:'Define the boundary', body:'Configure MCP permissions, issue scoped client tokens and review exact-action approval requests.' },{ icon: Workflow, number:'03', title:'Build and monitor', body:'Compose triggers, transforms, conditions and actions. Preview deterministic steps, inspect run history and reconcile interrupted runs.' }].map((item) => <article key={item.number} className="ab-panel p-6"><div className="flex items-center justify-between"><item.icon size={25} className="text-[var(--ab-accent)]" /><span className="font-mono text-xs text-[var(--ab-muted-text)]">{item.number}</span></div><h3 className="mt-8 text-xl font-semibold tracking-tight">{item.title}</h3><p className="mt-3 text-sm leading-relaxed text-[var(--ab-muted-text)]">{item.body}</p></article>)}
          </div>
          <div className="mt-6 grid gap-5 rounded-2xl border border-[var(--ab-border)] bg-[var(--ab-surface)] p-5 sm:p-8 lg:grid-cols-2">
            <div><p className="ab-eyebrow">Workflow studio</p><h3 className="mt-3 text-2xl font-semibold tracking-tight">Automate the predictable.</h3><p className="mt-3 max-w-md text-sm leading-relaxed text-[var(--ab-muted-text)]">Build deterministic sequences without a paid model dependency. Test transforms and conditions using sample data before allowing external actions.</p><p className="mt-5 text-xs text-[var(--ab-muted-text)]">Preview stops before the first reachable provider action.</p></div>
            <div className="space-y-2" aria-label="Example workflow">{[{label:'GitHub issue webhook',detail:'Trigger',icon:GitBranch},{label:'Format event payload',detail:'Transform',icon:Workflow},{label:'Check event conditions',detail:'Condition',icon:GitBranch},{label:'Send Slack notification',detail:'Authorized write',icon:ShieldCheck}].map((step,index) => <div key={step.label} className="flex items-center gap-3 rounded-lg border border-[var(--ab-border)] bg-[var(--ab-surface-muted)] p-3"><step.icon size={17} className="shrink-0 text-[var(--ab-accent)]" /><div className="min-w-0 flex-1"><p className="text-sm font-medium">{step.label}</p><p className="text-xs text-[var(--ab-muted-text)]">{step.detail}</p></div><span className="font-mono text-xs text-[var(--ab-muted-text)]">{index+1}</span></div>)}</div>
          </div>
        </section>
        <section id="security" className="scroll-mt-24 border-y border-[var(--ab-border)] bg-[var(--ab-surface)]">
          <div className="mx-auto grid max-w-7xl gap-8 px-4 py-14 sm:px-8 lg:grid-cols-[.8fr_1.2fr]"><div><p className="ab-eyebrow">Security model</p><h2 className="mt-3 text-3xl font-semibold tracking-tight">Permission is part of the workflow.</h2><p className="mt-4 text-sm leading-relaxed text-[var(--ab-muted-text)]">Authorization, execution and recovery are distinct. No blanket promise that every provider operation can be safely retried or undone.</p></div><div className="grid gap-5 sm:grid-cols-2">{[{icon:LockKeyhole,title:'Credential encryption',body:'Provider credentials are encrypted at rest using tenant-bound AES-256-GCM.'},{icon:ShieldCheck,title:'Action approval',body:'Interactive sensitive actions can require one-time, argument-bound authorization.'},{icon:CircleDot,title:'Automation consent',body:'Non-destructive workflow writes require explicit standing consent.'},{icon:GitBranch,title:'Execution review',body:'Persisted runs and interrupted-run review help investigate uncertain external effects.'}].map((item) => <div key={item.title} className="flex items-start gap-3"><item.icon size={19} className="mt-0.5 shrink-0 text-[var(--ab-accent)]" /><div><h3 className="text-sm font-semibold">{item.title}</h3><p className="mt-1 text-sm leading-relaxed text-[var(--ab-muted-text)]">{item.body}</p></div></div>)}</div></div>
        </section>
        <section className="mx-auto max-w-7xl px-4 py-14 sm:px-8"><div className="flex flex-wrap items-center justify-between gap-6 rounded-2xl bg-[#172033] p-7 text-white sm:p-10"><div><h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">Your tools. Your rules.</h2><p className="mt-2 text-sm text-slate-300">Create a workspace and configure your first integration.</p></div><Link href="/register" className="ab-primary-button">Create account <ChevronRight size={16} /></Link></div></section>
      </main>
      <footer className="border-t border-[var(--ab-border)]"><div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-6 text-xs text-[var(--ab-muted-text)] sm:px-8"><span className="flex items-center gap-2 font-medium"><ActionBridgeLogo className="h-6 w-6" /> ActionBridge</span><nav className="flex flex-wrap gap-4" aria-label="Footer"><a href="#platform">Platform</a><a href="#security">Security</a><Link href="/login">Sign in</Link></nav></div></footer>
    </div>
  );
}
