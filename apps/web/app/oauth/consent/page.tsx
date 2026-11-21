'use client';

import { ShieldCheck } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { ActionBridgeLogo } from '@/components/ProviderIcon';
import { ApiClientError, apiFetch } from '@/lib/api';

function ConsentBody() {
  const router = useRouter();
  const params = useSearchParams();
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const clientId = params.get('client_id') || '';
  const clientName = params.get('client_name') || 'MCP Client';
  const redirectUri = params.get('redirect_uri') || '';
  const codeChallenge = params.get('code_challenge') || '';
  const codeChallengeMethod = params.get('code_challenge_method') || 'S256';
  const resource = params.get('resource') || '';
  const scope = params.get('scope') || 'mcp:tools';
  const state = params.get('state') || undefined;

  useEffect(() => {
    apiFetch<{ user: { email: string } }>('/api/auth/me')
      .then((res) => setUserEmail(res.user.email))
      .catch(() => {
        const current = `/oauth/consent?${params.toString()}`;
        router.replace(`/login?next=${encodeURIComponent(current)}`);
      });
  }, [params, router]);

  const handleApprove = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ redirectUrl: string }>('/api/mcp/oauth/approve', {
        method: 'POST',
        body: JSON.stringify({
          client_id: clientId,
          redirect_uri: redirectUri,
          code_challenge: codeChallenge,
          code_challenge_method: codeChallengeMethod,
          resource,
          scope,
          state,
        }),
      });
      window.location.assign(res.redirectUrl);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Authorization approval failed.');
      setSubmitting(false);
    }
  };

  const handleDeny = () => {
    if (redirectUri) {
      const target = new URL(redirectUri);
      target.searchParams.set('error', 'access_denied');
      if (state) target.searchParams.set('state', state);
      window.location.assign(target.toString());
    } else {
      router.replace('/overview');
    }
  };

  return (
    <div className="bg-grid-subtle flex min-h-screen items-center justify-center bg-zinc-50 px-4 dark:bg-[#09090b]">
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-[#111114]">
        <div className="h-1 w-full bg-gradient-to-r from-indigo-500 to-violet-500" />
        <div className="p-8">
          <div className="flex items-center gap-3">
            <ActionBridgeLogo className="h-9 w-9 shadow-xs" />
            <div>
              <h1 className="text-lg font-semibold">Authorize MCP Client</h1>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Signed in as {userEmail ?? '...'}
              </p>
            </div>
          </div>

          <div className="mt-6 rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-sm dark:border-zinc-800 dark:bg-zinc-950/70">
            <div className="font-semibold">{clientName}</div>
            <div className="mt-1 font-mono text-xs text-zinc-500 dark:text-zinc-400">
              Client ID: {clientId}
            </div>
            <div className="mt-3 space-y-1.5 text-xs">
              <div>
                <span className="font-medium text-zinc-700 dark:text-zinc-300">Resource URI: </span>
                <span className="font-mono">{resource}</span>
              </div>
              <div>
                <span className="font-medium text-zinc-700 dark:text-zinc-300">
                  Requested Scopes:{' '}
                </span>
                <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 font-mono text-indigo-600 dark:text-indigo-300">
                  {scope}
                </span>
              </div>
              <div>
                <span className="font-medium text-zinc-700 dark:text-zinc-300">Redirect URI: </span>
                <span className="font-mono break-all text-zinc-500">{redirectUri}</span>
              </div>
            </div>
          </div>

          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              This token grants access only to tools enabled on your ActionBridge MCP endpoint.
              Third-party provider OAuth credentials remain encrypted and are never exposed to the
              client.
            </span>
          </div>

          {error && (
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="mt-6 flex gap-3">
            <button
              type="button"
              onClick={handleDeny}
              className="flex-1 rounded-lg border border-zinc-300 py-2.5 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Deny
            </button>
            <button
              type="button"
              disabled={submitting || !userEmail}
              onClick={handleApprove}
              className="flex-1 rounded-lg bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {submitting ? 'Authorizing...' : 'Approve Access'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ConsentPage() {
  return (
    <Suspense fallback={null}>
      <ConsentBody />
    </Suspense>
  );
}
