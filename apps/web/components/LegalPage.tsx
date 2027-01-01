import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ActionBridgeLogo } from './ProviderIcon';
import { ThemeToggle } from './ThemeToggle';

export const CONTACT_EMAIL = 'syednazeerofficial2007@gmail.com';

export function ContactLink() {
  return <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>;
}

export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <div className="ab-account-page">
      <header className="ab-container ab-account-header">
        <Link href="/" className="ab-brand" aria-label="ActionBridge home"><ActionBridgeLogo className="h-8 w-8" />ActionBridge</Link>
        <div>
          <Link href="/" className="ab-account-home"><ArrowLeft size={15} /> Home</Link>
          <ThemeToggle />
        </div>
      </header>
      <main className="ab-container ab-legal">
        <h1>{title}</h1>
        <p className="ab-legal-updated">Last updated {updated}</p>
        {children}
      </main>
      <footer className="ab-container ab-account-footer">
        <span>ActionBridge</span>
        <span className="ab-account-links"><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link></span>
      </footer>
    </div>
  );
}
