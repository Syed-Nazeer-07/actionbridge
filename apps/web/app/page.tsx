'use client';

import { FileText, KeyRound, LockKeyhole, Pause, Play, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { BeforeAfter } from '@/components/landing/BeforeAfter';
import { Catalog } from '@/components/landing/Catalog';
import { Connect } from '@/components/landing/Connect';
import { URL_PLACEHOLDER } from '@/components/landing/data';
import { Features } from '@/components/landing/Features';
import { Flows } from '@/components/landing/Flows';
import { LiveDemo } from '@/components/landing/LiveDemo';
import { PausedContext } from '@/components/landing/motion';
import { Marquee, Stats } from '@/components/landing/Ribbon';
import { Story } from '@/components/landing/Story';
import { Streams } from '@/components/landing/Streams';
import { ActionBridgeLogo } from '@/components/ProviderIcon';
import { ThemeToggle } from '@/components/ThemeToggle';
import { ACTION_COUNT, PROVIDERS } from '@/lib/provider-directory';
import { apiFetch, currentSessionBinding, rememberSignIn, prefetchWorkspaceRoute, sessionIdentityPath, type VerifiedWorkspaceUser } from '@/lib/api';

const REPOSITORY = 'https://github.com/Syed-Nazeer-07/actionbridge';
const COMMAND = `claude mcp add --transport http actionbridge ${URL_PLACEHOLDER}`;

const SECURITY = [
  [LockKeyhole, 'Encrypted credentials', 'Stored with AES-256-GCM, separately for each workspace.'],
  [ShieldCheck, 'Server-side rules', 'Checked on every call, whatever the client claims.'],
  [KeyRound, 'Separate client tokens', 'Revoke one client without disconnecting your apps.'],
  [FileText, 'Full history', 'Each call, its outcome and the approval behind it.'],
] as const;

const FAQS = [
  ['What is MCP?', 'The Model Context Protocol is how AI clients call outside tools. ActionBridge is an MCP server that sits between your client and your apps.'],
  ['Does approving run the action?', 'No. Approval lets your client retry that exact call once. If the arguments change, it has to ask again.'],
  ['Do I need an AI model to run a workflow?', 'No. Triggers, transforms, conditions and app actions run without one.'],
  ['Which apps work straight away?', 'Apps that take your own API token. Apps with a sign-in screen need the server operator to set up OAuth first.'],
  ['Is it ready for production?', 'It is an early beta on free hosting. It sleeps when idle and has no uptime guarantee, so start with accounts that are not sensitive.'],
] as const;

export default function HomePage() {
  const router = useRouter();
  const [paused, setPaused] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const binding = currentSessionBinding();
    // A successful /me response already verifies the current session. Hand it
    // off to the dashboard just like a successful credentials sign-in.
    apiFetch<{ user: VerifiedWorkspaceUser; csrfToken: string }>(sessionIdentityPath, {
      // Use the API client's read timeout so a sleeping host can finish starting.
      cache: 'no-store', signal: controller.signal,
    }).then(result => {
      if (!active || controller.signal.aborted || binding !== currentSessionBinding()) return;
      rememberSignIn(result);
      prefetchWorkspaceRoute('/overview');
      router.replace('/overview');
    }).catch(() => undefined);
    return () => { active = false; controller.abort(); };
  }, [router]);

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(COMMAND);
      setCopied(true);
    } catch {
      setCopied(false); // The command stays selectable when clipboard access is blocked.
    }
  }

  return (
    <PausedContext.Provider value={paused}>
      <div className="ab-lp" data-motion={paused ? 'paused' : 'running'}>
        <a href="#public-content" className="ab-skip">Skip to content</a>
        <p className="lp-announce">Early beta is open: {PROVIDERS.length} apps, {ACTION_COUNT} actions, one MCP endpoint</p>
        <header className="lp-header">
          <div className="lp-wrap lp-nav">
            <Link href="/" className="ab-brand" aria-label="ActionBridge home"><ActionBridgeLogo className="h-8 w-8" />ActionBridge</Link>
            <nav aria-label="Product navigation">
              <a href="#platform">How it works</a><a href="#features">Features</a><a href="#connect">Setup</a>
              <a href="#integrations">Apps</a><a href="#use-cases">Automations</a><a href="#security">Security</a>
            </nav>
            <div className="lp-account">
              <ThemeToggle />
              <Link href="/auth?mode=signin">Sign in</Link>
              <Link href="/auth?mode=signup" className="lp-btn lp-fill lp-sm">Start free</Link>
            </div>
          </div>
        </header>

        <main id="public-content" tabIndex={-1}>
          <section className="lp-hero">
            <Streams />
            <div className="lp-glow" aria-hidden="true" />
            <div className="lp-wrap">
              <p className="lp-pill"><b>MCP</b> Works with Claude Code, Cursor and VS Code</p>
              <h1>Your AI does the work. <span>You approve what matters.</span></h1>
              <p className="lp-lede">ActionBridge sits between your AI and your apps. Reads go straight through. Anything that writes stops and waits for you.</p>
              <div className="lp-cta">
                <Link href="/auth?mode=signup" className="lp-btn lp-fill">Create free account</Link>
                <a href="#platform" className="lp-btn">See how a request flows</a>
              </div>
              <div className="lp-cmd">
                <code><i aria-hidden="true">$</i> {COMMAND}</code>
                <button type="button" onClick={copyCommand}>{copied ? 'Copied' : 'Copy'}</button>
              </div>
              <LiveDemo />
            </div>
          </section>

          <Marquee />

          <div className="lp-wrap lp-frame">
            <Stats />
            <section id="platform" className="lp-sec"><div className="lp-inner"><Story /></div></section>
            <section id="features" className="lp-sec">
              <div className="lp-inner">
                <div className="lp-head"><h2>Everything between your AI and your apps</h2><p>The controls you would otherwise build yourself, in one workspace.</p></div>
                <Features />
              </div>
            </section>
            <section id="connect" className="lp-sec">
              <div className="lp-inner">
                <div className="lp-head"><h2>Connected in about two minutes</h2><p>Create a token, paste one line into your client, ask your first question.</p></div>
                <Connect />
              </div>
            </section>
            <section id="integrations" className="lp-sec">
              <div className="lp-inner">
                <div className="lp-head"><h2>Your apps, already wired</h2><p>Hover or tap an app to see what your AI can do with it.</p></div>
                <Catalog />
              </div>
            </section>
          </div>

          <section id="use-cases" className="lp-sec ab-invert">
            <div className="lp-wrap">
              <div className="lp-head"><h2>Automations that run without any AI</h2><p>Start them from a GitHub webhook, a schedule or a click. Write steps still follow your rules.</p></div>
              <Flows />
            </div>
          </section>

          <div className="lp-wrap lp-frame">
            <section className="lp-sec">
              <div className="lp-inner">
                <div className="lp-head"><h2>Stop pasting API keys into every AI tool</h2></div>
                <BeforeAfter />
              </div>
            </section>
            <section id="security" className="lp-sec">
              <div className="lp-inner">
                <div className="lp-head"><h2>Built so that “no” really means no</h2><p>New workspaces start strict. You open things up one by one.</p></div>
                <ul className="lp-four">
                  {SECURITY.map(([Icon, title, text]) => <li key={title}><Icon size={30} strokeWidth={1.7} aria-hidden="true" /><h3>{title}</h3><p>{text}</p></li>)}
                </ul>
              </div>
            </section>
            <section id="questions" className="lp-sec">
              <div className="lp-inner lp-faq">
                <h2>Questions people ask first</h2>
                <div>
                  {FAQS.map(([question, answer], i) => <details key={question} open={i === 0}><summary>{question}</summary><p>{answer}</p></details>)}
                </div>
              </div>
            </section>
          </div>

          <section className="lp-final">
            <div className="lp-wrap">
              <h2>Give your AI hands.<br />Keep yours on the switch.</h2>
              <div className="lp-cta">
                <Link href="/auth?mode=signup" className="lp-btn lp-fill">Create free account</Link>
                <a href="#connect" className="lp-btn lp-solid">Read the setup</a>
              </div>
            </div>
          </section>
        </main>

        <footer className="lp-footer">
          <nav className="lp-wrap lp-foot" aria-label="Footer">
            <div>
              <span className="ab-brand"><ActionBridgeLogo className="h-8 w-8" />ActionBridge</span>
              <p>One MCP endpoint for your apps, with your approval built in.</p>
            </div>
            <div><h2>Product</h2><a href="#platform">How it works</a><a href="#features">Features</a><a href="#integrations">Apps</a><a href="#use-cases">Automations</a></div>
            <div><h2>Resources</h2><a href="#connect">Setup</a><a href="#questions">Questions</a><a href={`${REPOSITORY}/blob/main/docs/SECURITY.md`}>Security notes</a><a href={REPOSITORY}>GitHub</a><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link></div>
            <div><h2>Account</h2><Link href="/auth?mode=signin">Sign in</Link><Link href="/auth?mode=signup">Create account</Link></div>
          </nav>
          <p className="lp-word" data-word="ActionBridge" aria-hidden="true" />
        </footer>

        <button type="button" className="lp-motion" onClick={() => setPaused(value => !value)}>
          {paused ? <><Play size={13} /> Play motion</> : <><Pause size={13} /> Pause motion</>}
        </button>
      </div>
    </PausedContext.Provider>
  );
}
