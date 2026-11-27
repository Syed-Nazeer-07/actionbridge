'use client';

import { ArrowRight, Moon, Sun } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { ActionBridgeLogo, ProviderIcon } from '@/components/ProviderIcon';
import { BridgePreview } from '@/components/BridgePreview';
import { LandingFeatures } from '@/components/LandingFeatures';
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
          <nav aria-label="Product navigation" className="ab-simple-navlinks"><a href="#platform">Product</a><a href="#integrations">Integrations</a><a href="#security">Security</a></nav>
          <div className="flex shrink-0 items-center gap-3"><button type="button" aria-label="Toggle theme" onClick={toggleTheme} className="ab-icon-button">{theme === 'dark' ? <Sun size={17}/> : <Moon size={17}/>}</button><Link href="/login" className="text-sm font-medium">Sign in</Link><Link href="/register" className="ab-primary-button hidden lg:inline-flex">Create account <ArrowRight size={15}/></Link></div>
        </div>
      </header>
      <main id="public-content">
        <section className="ab-simple-hero ab-container">
          <div className="ab-simple-intro ab-enter">
            <h1>Your tools.<br/>Connected.</h1>
            <p>Connect apps, automate tasks, and control what AI can do.</p>
            <div className="ab-simple-actions"><Link href="/register" className="ab-primary-button">Create account <ArrowRight size={17}/></Link><a href="#platform" className="ab-simple-demo">See how it works <ArrowRight size={15}/></a></div>
          </div>
          <div className="ab-enter ab-enter-late"><BridgePreview/></div>
        </section>
        <section id="integrations" className="ab-simple-integrations">
          <div className="ab-container"><p className="ab-simple-label">Supported integrations</p><div className="ab-simple-provider-list">{providers.map(([id,name])=><div key={id}><ProviderIcon provider={id} className="h-7 w-7"/><span>{name}</span></div>)}</div></div>
        </section>
        <section id="platform" className="ab-container ab-simple-platform">
          <h2 className="ab-scroll-reveal">Connect. Automate. Control.</h2>
          <div className="ab-simple-features">
            {[['01','Connect your apps','Manage connections in one place.'],['02','Build workflows','Automate tasks across your tools.'],['03','Stay in control','Set permissions and review actions.']].map(([number,title,body])=><article key={number} className="ab-scroll-reveal"><span>{number}</span><h3>{title}</h3><p>{body}</p></article>)}
          </div>
          <LandingFeatures />
          <div className="ab-simple-bottom"><h2>Get started.</h2><Link href="/register" className="ab-primary-button">Create account <ArrowRight size={17}/></Link></div>
        </section>
      </main>
      <footer className="ab-simple-footer"><div className="ab-container"><Link href="/" className="flex items-center gap-2 font-medium"><ActionBridgeLogo className="h-7 w-7"/>ActionBridge</Link><nav aria-label="Footer navigation"><a href="#security">Security</a><Link href="/login">Sign in</Link></nav></div></footer>
    </div>
  );
}
