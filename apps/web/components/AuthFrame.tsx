'use client';
import { ArrowLeft, LockKeyhole, Moon, Network, ShieldCheck, Sun } from 'lucide-react';
import Link from 'next/link';
import { ActionBridgeLogo } from './ProviderIcon';
import { useTheme } from './ThemeProvider';

export function AuthFrame({ children, mode }: { children: React.ReactNode; mode: 'login' | 'register' }) {
  const { theme, toggleTheme } = useTheme();
  return (
    <div className="ab-auth min-h-screen">
      <header className="mx-auto flex max-w-7xl items-center justify-between px-4 py-5 sm:px-8">
        <Link href="/" className="flex items-center gap-2 text-sm font-semibold"><ActionBridgeLogo className="h-8 w-8" /> ActionBridge</Link>
        <div className="flex items-center gap-3"><Link href="/" className="flex items-center gap-1.5 text-xs text-[var(--ab-muted-text)]"><ArrowLeft size={14} /> Home</Link><button type="button" onClick={toggleTheme} aria-label="Toggle theme" className="ab-icon-button">{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}</button></div>
      </header>
      <main className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-8 sm:px-8 lg:grid-cols-2 lg:gap-14 lg:py-16">
        <section className="hidden overflow-hidden rounded-2xl bg-[#172033] p-10 text-white lg:block">
          <p className="text-xs font-semibold tracking-wider text-indigo-200 uppercase">ActionBridge workspace</p>
          <h2 className="mt-8 text-4xl font-semibold leading-tight tracking-[-0.035em]">{mode === 'login' ? 'Return to your control plane.' : 'Build your integration workspace.'}</h2>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-slate-300">Configure provider accounts, MCP access and workflows with explicit permissions.</p>
          <div className="mt-12 space-y-5">
            {[{icon:Network,title:'Connected tools',body:'One gateway for supported provider accounts.'},{icon:ShieldCheck,title:'Granular access',body:'Scoped tokens and interactive action approvals.'},{icon:LockKeyhole,title:'Encrypted credential storage',body:'Tenant-bound protection for provider credentials.'}].map((feature) => <div className="flex items-start gap-3" key={feature.title}><feature.icon size={20} className="mt-1 shrink-0 text-indigo-200" /><div><p className="text-sm font-semibold">{feature.title}</p><p className="mt-1 text-xs text-slate-300">{feature.body}</p></div></div>)}
          </div>
        </section>
        <section className="ab-panel mx-auto w-full max-w-md p-6 sm:p-9">{children}</section>
      </main>
    </div>
  );
}
