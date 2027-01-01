'use client';

import { ArrowLeft, Check, Clock, Lock } from 'lucide-react';
import Link from 'next/link';
import { ActionBridgeLogo } from './ProviderIcon';
import { ThemeToggle } from './ThemeToggle';

export function AuthFrame({ children, mode = 'signin' }: { children: React.ReactNode; mode?: 'signin' | 'signup' }) {
  return (
    <div className="ab-account-page" data-auth-mode={mode}>
      <header className="ab-container ab-account-header">
        <Link href="/" className="ab-brand" aria-label="ActionBridge home"><ActionBridgeLogo className="h-8 w-8" />ActionBridge</Link>
        <div>
          <Link href="/" className="ab-account-home"><ArrowLeft size={15} /> Home</Link>
          <ThemeToggle />
        </div>
      </header>
      <main className="ab-container ab-account-main">
        <div className="ab-account-card">
          <section className="ab-account-content">{children}</section>
          <aside className="ab-account-art ab-invert" aria-label="Workspace access controls">
            <h2>Your AI gets the tools. You keep the keys.</h2>
            <p>Connect your apps once, without handing their credentials to every AI client.</p>
            <div className="ab-auth-policy">
              <div className="ab-auth-policy-heading">Illustrative access policy</div>
              <dl>
                <div><dt>Read actions</dt><dd className="is-ok"><Check size={15} /> Allowed</dd></div>
                <div><dt>Write actions</dt><dd className="is-wait"><Clock size={15} /> Waits for you</dd></div>
                <div><dt>App credentials</dt><dd><Lock size={14} /> Encrypted</dd></div>
              </dl>
            </div>
          </aside>
        </div>
      </main>
      <footer className="ab-container ab-account-footer"><span className="ab-account-legal">By using ActionBridge you agree to the <Link href="/terms">terms of use</Link> and the <Link href="/privacy">privacy policy</Link>.</span><Link href="/#security">Security</Link></footer>
    </div>
  );
}
