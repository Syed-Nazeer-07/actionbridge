'use client';

import { ArrowRight, Moon, Sun, ShieldCheck, Workflow, Terminal, Activity, KeyRound, GitBranch, Clock } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { ActionBridgeLogo, ProviderIcon } from '@/components/ProviderIcon';
import { BridgePreview } from '@/components/BridgePreview';
import { LandingFeatures } from '@/components/LandingFeatures';
import { ClientGateway, GettingStarted, IntegrationCatalog } from '@/components/LandingProductSections';
import { useTheme } from '@/components/ThemeProvider';
import { apiFetch } from '@/lib/api';

const providers = [
  ['github','GitHub'], ['slack','Slack'], ['notion','Notion'],
  ['google-calendar','Google Calendar'], ['youtube','YouTube'],
] as const;

export default function HomePage() {
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();
  useEffect(() => {
    let active = true;
    apiFetch('/api/auth/me').then(() => { if (active) router.replace('/overview'); }).catch(() => undefined);
    return () => { active = false; };
  }, [router]);
  return (
    <div className="ab-marketing ab-simple min-h-screen">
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
            <div className="ab-identity-kicker"><span/> MCP GATEWAY &amp; AUTOMATION</div>
            <h1>Give AI access.<br/><em>Keep control.</em></h1>
            <p>One secure connection layer for your apps, AI clients and automated workflows. Define what can run, approve sensitive actions and see every outcome.</p>
            <div className="ab-simple-actions"><Link href="/auth?mode=signup" className="ab-primary-button">Create account <ArrowRight size={17}/></Link><a href="#platform" className="ab-simple-demo">See how it works <ArrowRight size={15}/></a></div>
          </div>
          <div className="ab-enter ab-enter-late"><BridgePreview/></div>
        </section>
        <section id="integrations" className="ab-simple-integrations">
          <div className="ab-container"><p className="ab-simple-label">Supported integrations</p><div className="ab-simple-provider-list">{providers.map(([id,name])=><div key={id}><ProviderIcon provider={id} className="h-7 w-7"/><span>{name}</span></div>)}</div></div>
        </section>
        <section className="ab-container ab-identity-capabilities" aria-label="Platform capabilities"><div><strong>05</strong><span>Supported providers</span></div><div><strong>41</strong><span>Registered tools</span></div><div><strong>MCP</strong><span>Streamable HTTP</span></div><div><strong>Policy</strong><span>Server-enforced access</span></div></section>
        <LandingFeatures />
        <IntegrationCatalog />
        <ClientGateway />
        <section id="use-cases" className="ab-identity-usecases">
          <div className="ab-container">
            <div className="ab-product-heading"><div><span className="ab-product-label">Practical workflows</span><h2>Less switching.<br/>More getting done.</h2></div><p>Examples of what connected accounts and granted permissions make possible. These are illustrative, not live runs.</p></div>
            <div className="ab-identity-casegrid">
              {[
                {icon:GitBranch,title:'Engineering operations',desc:'Turn GitHub events into clear team notifications.',from:'GitHub issue',via:'Format payload',to:'Slack message',tag:'Webhook trigger'},
                {icon:Clock,title:'Personal productivity',desc:'Give an AI client calendar context and require approval before changes.',from:'AI client',via:'Review request',to:'Calendar event',tag:'Human approval'},
                {icon:Activity,title:'Creator reporting',desc:'Collect video statistics and organize results in a connected workspace.',from:'YouTube metrics',via:'Transform data',to:'Notion page',tag:'Scheduled workflow'},
              ].map(item=><article key={item.title} className="ab-identity-case"><div className="ab-case-top"><item.icon size={23} strokeWidth={1.65}/><span>{item.tag}</span></div><h3>{item.title}</h3><p>{item.desc}</p><div className="ab-case-flow"><span>{item.from}</span><ArrowRight size={14}/><span>{item.via}</span><ArrowRight size={14}/><span>{item.to}</span></div></article>)}
            </div>
          </div>
        </section>
        <section className="ab-container ab-identity-principles" aria-label="How execution is controlled">
          <div className="ab-product-heading"><div><span className="ab-product-label">Built for controlled execution</span><h2>Visibility at every step.</h2></div><p>Keep credentials separate from clients and make permissions explicit.</p></div>
          <div className="ab-identity-principlegrid">{[{icon:KeyRound,title:'Scoped credentials',text:'Provider credentials remain on the server.'},{icon:ShieldCheck,title:'Explicit approval',text:'Review sensitive requests before they run.'},{icon:Workflow,title:'Deterministic workflows',text:'Chain supported actions without requiring a language model.'},{icon:Terminal,title:'Client connectivity',text:'Connect compatible remote MCP clients using scoped tokens.'}].map(item=><article key={item.title}><item.icon size={22} strokeWidth={1.7}/><h3>{item.title}</h3><p>{item.text}</p></article>)}</div>
        </section>
        <GettingStarted />
        <section className="ab-container ab-identity-final"><div><span className="ab-product-label">Your workspace starts here</span><h2>Connect your first tool.</h2><p>Explore permissions, set up a connection and build a workflow at your own pace.</p></div><Link href="/auth?mode=signup" className="ab-primary-button">Create account <ArrowRight size={17}/></Link></section>
      </main>
      <footer className="ab-expanded-footer"><div className="ab-container"><div className="ab-footer-grid"><div className="ab-footer-brand"><Link href="/" className="flex items-center gap-2 font-semibold"><ActionBridgeLogo className="h-8 w-8"/>ActionBridge</Link><p>One connection layer for your tools.</p></div><nav aria-label="Product links"><strong>Product</strong><a href="#platform">Workspace</a><a href="#connections">Integrations</a><a href="#client-access">MCP access</a></nav><nav aria-label="Support links"><strong>Resources</strong><a href="#security">Security</a><a href="#getting-started">Getting started</a><a href="#questions">Questions</a></nav><nav aria-label="Account links"><strong>Account</strong><Link href="/auth?mode=signin">Sign in</Link><Link href="/auth?mode=signup">Create account</Link></nav></div><div className="ab-footer-bottom"><span>ActionBridge</span><a href="#public-content">Back to top ↑</a></div></div></footer>
    </div>
  );
}
