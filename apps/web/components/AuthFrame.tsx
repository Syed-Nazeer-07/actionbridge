'use client';

import { ArrowLeft, Moon, Sun } from 'lucide-react';
import Link from 'next/link';
import { ActionBridgeLogo, ProviderIcon } from './ProviderIcon';
import { BridgePreview } from './BridgePreview';
import { useTheme } from './ThemeProvider';

export function AuthFrame({ children }: { children: React.ReactNode }) {
  const { theme, toggleTheme } = useTheme();
  return <div className="ab-account-page min-h-screen">
    <header className="ab-container ab-account-header">
      <Link href="/" className="ab-brand flex items-center gap-2.5" aria-label="ActionBridge home"><ActionBridgeLogo className="h-8 w-8"/>ActionBridge</Link>
      <div><Link href="/" className="ab-account-home"><ArrowLeft size={15}/> Home</Link><button type="button" onClick={toggleTheme} aria-label="Toggle theme" className="ab-icon-button">{theme==='dark'?<Sun size={17}/>:<Moon size={17}/>}</button></div>
    </header>
    <main className="ab-container ab-account-main">
      <div className="ab-account-card">
        <section className="ab-account-content">{children}</section>
        <aside className="ab-account-art" aria-label="Connected tools">
          <div className="ab-account-art-heading"><h2>Your tools.<br/>One workspace.</h2><p>Connect, automate and stay in control.</p></div>
          <BridgePreview/>
          <div className="ab-account-integrations" aria-label="Supported integrations">{['github','slack','notion','google-calendar','youtube'].map(id=><ProviderIcon key={id} provider={id} className="h-6 w-6"/>)}</div>
        </aside>
      </div>
    </main>
    <footer className="ab-container ab-account-footer"><span>ActionBridge</span><Link href="/#security">Security</Link></footer>
  </div>;
}
