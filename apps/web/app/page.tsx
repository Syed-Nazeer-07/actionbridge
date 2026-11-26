'use client';

import {
  ArrowRight,
  Blocks,
  CheckCircle2,
  Lock,
  Moon,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Terminal,
  Workflow,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ActionBridgeLogo, ProviderBadge } from '@/components/ProviderIcon';
import { useTheme } from '@/components/ThemeProvider';
import { apiFetch } from '@/lib/api';

export default function HomePage() {
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    apiFetch('/api/auth/me')
      .then(() => {
        router.replace('/overview');
      })
      .catch(() => {
        setChecked(true);
      });
  }, [router]);

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-[#09090b] dark:text-zinc-100">
      <header className="sticky top-0 z-30 border-b border-zinc-200/80 bg-white/80 backdrop-blur-md dark:border-zinc-800/80 dark:bg-[#09090b]/80">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3.5">
          <div className="flex items-center gap-2.5">
            <ActionBridgeLogo className="h-8 w-8 shadow-xs" />
            <div>
              <span className="text-base font-semibold tracking-tight">ActionBridge</span>
              <span className="ml-2 hidden rounded-md bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-indigo-600 sm:inline dark:text-indigo-300">
                MCP v2
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              className="rounded-lg p-2 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <Link
              href="/login"
              className="rounded-lg px-3.5 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white"
            >
              Sign in
            </Link>
            <Link
              href="/register"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-indigo-500"
            >
              Create account
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </header>

      <main>
        <section className="bg-grid-subtle border-b border-zinc-200/80 dark:border-zinc-800/80">
          <div className="mx-auto grid max-w-6xl items-center gap-12 px-6 py-16 lg:grid-cols-12 lg:py-20">
            <div className="lg:col-span-7">
              <div className="inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-white px-3 py-1 text-xs font-medium text-indigo-700 shadow-2xs dark:border-indigo-500/30 dark:bg-zinc-900 dark:text-indigo-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                MCP gateway · OAuth 2.1 + PKCE
              </div>
              <h1 className="mt-5 text-4xl font-bold tracking-tight sm:text-5xl">
                Universal MCP Integration. Automate with control.
              </h1>
              <p className="mt-4 max-w-2xl text-base leading-relaxed text-zinc-600 sm:text-lg dark:text-zinc-400">
                Connect YouTube, GitHub, Notion, Slack, and Google Calendar inside an encrypted
                credential vault. Expose least-privilege tools over Streamable HTTP with
                argument-bound approvals for sensitive interactive writes and explicit consent for automated workflow writes.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link
                  href="/register"
                  className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-500"
                >
                  Get started
                  <ArrowRight className="h-4 w-4" />
                </Link>
                <Link
                  href="/login"
                  className="rounded-xl border border-zinc-300 bg-white px-5 py-2.5 text-sm font-semibold text-zinc-700 shadow-2xs transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  {checked ? 'Sign in to dashboard' : 'Checking session...'}
                </Link>
              </div>
            </div>

            <div className="lg:col-span-5">
              <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-950 text-zinc-100 shadow-2xl dark:border-zinc-800">
                <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/90 px-4 py-2.5">
                  <div className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
                    <span className="h-2.5 w-2.5 rounded-full bg-amber-500/80" />
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-500/80" />
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-[11px] text-zinc-400">
                    <Terminal className="h-3 w-3" />
                    Illustrative MCP execution
                  </div>
                </div>
                <div className="space-y-3 p-4 font-mono text-xs leading-relaxed">
                  <div className="text-zinc-400">
                    <span className="text-emerald-400">$</span> tools/call{' '}
                    <span className="text-indigo-300">github_create_issue</span>
                  </div>
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                    <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                      <ShieldAlert className="h-3.5 w-3.5" />
                      APPROVAL_REQUIRED
                    </div>
                    <div className="mt-1 text-amber-200/80">
                      Blocked until approved in /approvals (SHA-256 args locked)
                    </div>
                  </div>
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-200">
                    <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      200 OK · Issue #42 Created
                    </div>
                    <div className="mt-1 text-emerald-200/80">
                      Approval consumed atomically · Logged with redacted secrets
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-6 py-12">
          <div className="mb-10 grid gap-5 rounded-2xl border border-zinc-200 bg-white p-6 md:grid-cols-3 dark:border-zinc-800 dark:bg-zinc-900">
            {[
              { number: '01', title: 'Connect your tools', body: 'Link supported provider accounts and review the granted access.' },
              { number: '02', title: 'Choose what can run', body: 'Configure MCP tool policies or build a workflow with explicit write consent.' },
              { number: '03', title: 'Track every run', body: 'Inspect execution history, approvals and interrupted runs in one workspace.' },
            ].map((step) => <div key={step.number} className="min-w-0"><span className="font-mono text-sm text-indigo-600 dark:text-indigo-400">{step.number}</span><h2 className="mt-2 text-lg font-semibold">{step.title}</h2><p className="mt-1 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">{step.body}</p></div>)}
          </div>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Official Provider Adapters
            </h2>
            <span className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
              <Blocks className="h-3.5 w-3.5" /> 41 typed tools
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {[
              { id: 'youtube', name: 'YouTube', note: 'Data v3 & Analytics' },
              { id: 'github', name: 'GitHub', note: 'Apps, Issues & PRs' },
              { id: 'notion', name: 'Notion', note: 'Pages & Data Sources' },
              { id: 'slack', name: 'Slack', note: 'Channels & Threads' },
              { id: 'google-calendar', name: 'Google Calendar', note: 'Events & Free/Busy' },
            ].map((p) => (
              <div
                key={p.id}
                className="flex items-center gap-3 rounded-xl border border-zinc-200 bg-white p-3.5 shadow-2xs transition-colors hover:border-zinc-300 dark:border-zinc-800 dark:bg-[#111114] dark:hover:border-zinc-700"
              >
                <ProviderBadge provider={p.id} size="sm" />
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">{p.name}</div>
                  <div className="truncate text-xs text-zinc-500 dark:text-zinc-400">{p.note}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-10 grid gap-5 md:grid-cols-2 lg:grid-cols-4">
            {[
              {
                icon: Server,
                title: 'MCP server',
                body: 'Official @modelcontextprotocol/server v2 Streamable HTTP endpoint with RFC 9728, RFC 8414, RFC 7591, and RFC 8707 audience-bound tokens.',
              },
              {
                icon: Lock,
                title: 'Encrypted Credential Vault',
                body: 'Downstream provider OAuth tokens stay encrypted with versioned AES-256-GCM + tenant AAD with tenant-bound encryption and log redaction.',
              },
              {
                icon: ShieldCheck,
                title: 'Server-Enforced Approvals',
                body: 'Interactive sensitive writes can require exact-argument approval. Workflow writes require explicit standing consent.',
              },
              {
                icon: Workflow,
                title: 'Deterministic Workflows',
                body: 'Trigger multi-step automations via manual runs, cron schedules, or HMAC-verified GitHub & Slack webhooks with persisted runs, retry controls and interrupted-run review.',
              },
            ].map((card) => {
              const Icon = card.icon;
              return (
                <div
                  key={card.title}
                  className="rounded-xl border border-zinc-200 bg-white p-5 shadow-2xs dark:border-zinc-800 dark:bg-[#111114]"
                >
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-600 ring-1 ring-inset ring-indigo-500/20 dark:text-indigo-400">
                    <Icon className="h-4 w-4" />
                  </div>
                  <h3 className="mt-3.5 text-sm font-semibold">{card.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {card.body}
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}
