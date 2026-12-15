'use client';

import { ArrowRight, Moon, Sun, ShieldCheck, GitBranch, Terminal } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { ActionBridgeLogo, ProviderIcon } from '@/components/ProviderIcon';
import { BridgePreview } from '@/components/BridgePreview';
import { LandingFeatures } from '@/components/LandingFeatures';
import { ClientGateway, GettingStarted, IntegrationCatalog, WorkflowScenarios } from '@/components/LandingProductSections';
import { useTheme } from '@/components/ThemeProvider';
import { apiFetch, rememberSignIn, prefetchWorkspaceRoute, type VerifiedWorkspaceUser } from '@/lib/api';

const providers = [
  ['github','GitHub'], ['slack','Slack'], ['notion','Notion'],
  ['google-calendar','Google Calendar'], ['youtube','YouTube'],
] as const;

export default function HomePage() {
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    // A successful /me response already verifies the current session. Hand it
    // off to the dashboard just like a successful credentials sign-in.
    apiFetch<{ user: VerifiedWorkspaceUser; csrfToken: string }>('/api/auth/me', {
      cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
    }).then(result => {
      if (!active || controller.signal.aborted) return;
      rememberSignIn(result);
      prefetchWorkspaceRoute('/overview');
      router.replace('/overview');
    }).catch(() => undefined);
    return () => { active = false; controller.abort(); };
  }, [router]);
  return (
    <div className="ab-marketing ab-simple ab-product-led min-h-screen">
      <a href="#public-content" className="ab-skip">Skip to content</a>
      <header className="ab-simple-header sticky top-0 z-30">
        <div className="ab-container ab-simple-nav">
          <Link href="/" className="ab-brand flex shrink-0 items-center gap-2.5" aria-label="ActionBridge home"><ActionBridgeLogo className="h-8 w-8"/><span>ActionBridge</span></Link>
          <nav aria-label="Product navigation" className="ab-simple-navlinks"><a href="#platform">Product</a><a href="#integrations">Integrations</a><a href="#use-cases">Use cases</a><a href="#security">Security</a></nav>
          <div className="flex shrink-0 items-center gap-3"><button type="button" aria-label="Toggle theme" onClick={toggleTheme} className="ab-icon-button">{theme === 'dark' ? <Sun size={17}/> : <Moon size={17}/>}</button><Link href="/auth?mode=signin" className="text-sm font-medium">Sign in</Link><Link href="/auth?mode=signup" className="ab-primary-button hidden lg:inline-flex">Create account <ArrowRight size={15}/></Link></div>
        </div>
      </header>
      <main id="public-content">
        <section className="ab-simple-hero ab-container">
          <div className="ab-simple-intro ab-enter">
            <div className="ab-hero-context"><Terminal size={15}/> MCP gateway &amp; workflow automation</div>
            <h1>Connect your tools.<br/>Control what runs.</h1>
            <p>Give AI clients a single endpoint for your connected apps. Automate routine work, review sensitive actions and inspect every execution.</p>
            <div className="ab-simple-actions"><Link href="/auth?mode=signup" className="ab-primary-button">Create account <ArrowRight size={17}/></Link><a href="#platform" className="ab-simple-demo">See how it works <ArrowRight size={15}/></a></div>
          </div>
          <div className="ab-hero-console ab-enter ab-enter-late">
            <div className="ab-hero-console-bar"><span><ActionBridgeLogo className="h-5 w-5"/> ActionBridge / Gateway</span><span>Product preview</span></div>
            <BridgePreview/>
            <div className="ab-hero-console-bottom">
              <div><GitBranch size={17}/><span><strong>GitHub → Slack</strong><small>Webhook workflow</small></span><span className="ab-hero-console-state">Configured example</span></div>
              <div><ShieldCheck size={17}/><span><strong>Create issue</strong><small>GitHub · MCP request</small></span><span className="ab-hero-console-state ab-hero-review">Approval required</span></div>
            </div>
          </div>
        </section>
        <section id="integrations" className="ab-simple-integrations">
          <div className="ab-container"><p className="ab-simple-label">Supported integrations</p><div className="ab-simple-provider-list">{providers.map(([id,name])=><div key={id}><ProviderIcon provider={id} className="h-7 w-7"/><span>{name}</span></div>)}</div></div>
        </section>
        <LandingFeatures />
        <WorkflowScenarios />
        <IntegrationCatalog />
        <ClientGateway />
        <GettingStarted />
        <section className="ab-container ab-identity-final"><div><h2>Connect your first tool.</h2><p>Set up an integration and try a read-only action.</p></div><Link href="/auth?mode=signup" className="ab-primary-button">Create account <ArrowRight size={17}/></Link></section>
      </main>
      <footer className="ab-expanded-footer"><div className="ab-container"><div className="ab-footer-grid"><div className="ab-footer-brand"><Link href="/" className="flex items-center gap-2 font-semibold"><ActionBridgeLogo className="h-8 w-8"/>ActionBridge</Link><p>One connection layer for your tools.</p></div><nav aria-label="Product links"><strong>Product</strong><a href="#platform">Workspace</a><a href="#connections">Integrations</a><a href="#client-access">MCP access</a></nav><nav aria-label="Support links"><strong>Resources</strong><a href="#security">Security</a><a href="#getting-started">Getting started</a><a href="#questions">Questions</a></nav><nav aria-label="Account links"><strong>Account</strong><Link href="/auth?mode=signin">Sign in</Link><Link href="/auth?mode=signup">Create account</Link></nav></div><div className="ab-footer-bottom"><span>ActionBridge</span><a href="#public-content">Back to top ↑</a></div></div></footer>
    </div>
  );
}
