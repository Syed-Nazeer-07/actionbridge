'use client';

import { ArrowLeft, Check, Moon, ShieldCheck, Sun } from 'lucide-react';
import Link from 'next/link';
import { ActionBridgeLogo } from './ProviderIcon';
import { useTheme } from './ThemeProvider';

export function AuthFrame({ children, mode = 'signin' }: { children: React.ReactNode; mode?: 'signin' | 'signup' }) {
  const { theme, toggleTheme } = useTheme();
  return <div className="ab-account-page ab-identity-auth min-h-screen" data-auth-mode={mode}>
    <header className="ab-container ab-account-header">
      <Link href="/" className="ab-brand flex items-center gap-2.5" aria-label="ActionBridge home"><ActionBridgeLogo className="h-9 w-9"/>ActionBridge</Link>
      <div><Link href="/" className="ab-account-home"><ArrowLeft size={15}/> Home</Link><button type="button" onClick={toggleTheme} aria-label="Toggle theme" className="ab-icon-button">{theme==='dark'?<Sun size={17}/>:<Moon size={17}/>}</button></div>
    </header>
    <main className="ab-container ab-account-main">
      <div className="ab-account-card">
        <section className="ab-account-content">{children}</section>
        <aside className="ab-account-art ab-access-story" aria-label="Workspace access controls">
          <div className="ab-auth-grid" aria-hidden="true"/>
          <div className="ab-auth-story-top"><span className="ab-auth-story-mark"><ShieldCheck size={22} strokeWidth={1.6}/></span><span>THE CONTROL LAYER</span></div>
          <div className="ab-auth-story-copy"><h2>A workspace built around permission.</h2><p>Connect your applications without handing their credentials to every AI client.</p></div>
          <div className="ab-auth-policy" aria-label="Example access policy">
            <div className="ab-auth-policy-heading"><span>Illustrative access policy</span><span className="ab-auth-policy-dot">Scoped</span></div>
            <div><span>Read tools</span><strong><Check size={15}/> Allowed</strong></div>
            <div><span>Write actions</span><strong>Approval required</strong></div>
            <div><span>Provider credentials</span><strong>Encrypted at rest</strong></div>
          </div>
          <p className="ab-auth-story-foot">Your permissions stay in your hands.</p>
        </aside>
      </div>
    </main>
    <footer className="ab-container ab-account-footer"><span>ActionBridge</span><Link href="/#security">Security</Link></footer>
  </div>;
}
