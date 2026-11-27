'use client';
import { ArrowLeft, LockKeyhole, Moon, Sun } from 'lucide-react';
import Link from 'next/link';
import { ActionBridgeLogo } from './ProviderIcon';
import { useTheme } from './ThemeProvider';


export function AuthFrame({ children, mode }: { children: React.ReactNode; mode: 'login' | 'register' }) {
  const { theme, toggleTheme } = useTheme();
  return (
    <div className="ab-auth ab-auth-layout min-h-screen">
      <header className="ab-container flex items-center justify-between py-5">
        <Link href="/" className="ab-brand flex items-center gap-2.5"><ActionBridgeLogo className="h-9 w-9" /> ActionBridge<span className="sr-only"> home</span></Link>
        <div className="flex items-center gap-3"><Link href="/" className="flex items-center gap-1.5 text-sm text-[var(--ab-muted-text)] hover:underline"><ArrowLeft size={15} /> Home</Link><button type="button" onClick={toggleTheme} aria-label="Toggle theme" className="ab-icon-button">{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}</button></div>
      </header>
      <main className="ab-container ab-auth-grid">
        <section className="ab-auth-art ab-enter hidden lg:flex">
          <div className="relative z-10"><p className="text-xs font-semibold uppercase tracking-[.16em] text-indigo-200">ActionBridge workspace</p>
          <h2>{mode === 'login' ? 'Manage your integrations.' : 'Set up your workspace.'}</h2>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-slate-300">Connect providers, configure MCP access, and build workflows with explicit permissions.</p></div>
          <div className="ab-auth-spec"><div className="ab-auth-spec-header">Workspace architecture</div><dl><div><dt>Client access</dt><dd>Scoped MCP tokens</dd></div><div><dt>Provider credentials</dt><dd>AES-256-GCM encryption</dd></div><div><dt>Action policy</dt><dd>Explicit approvals</dd></div><div><dt>Execution</dt><dd>Auditable run history</dd></div></dl></div>
          <div className="relative z-10 flex items-center gap-2 text-xs text-slate-300"><LockKeyhole size={15} /> Encrypted credentials · Scoped access · Action approvals</div>
        </section>
        <section className="ab-auth-form ab-enter ab-enter-late mx-auto w-full max-w-md">{children}</section>
      </main>
      <footer className="ab-container flex flex-wrap items-center justify-between gap-3 py-5 text-xs text-[var(--ab-muted-text)]"><span>ActionBridge · Integration control plane</span><Link href="/#security" className="hover:underline">Security model</Link></footer>
    </div>
  );
}
