'use client';

import { ShieldCheck } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { ActionBridgeLogo } from '@/components/ProviderIcon';
import { ApiClientError, apiFetch } from '@/lib/api';

function ConsentBody() {
  const router = useRouter();
  const params = useSearchParams();
  type ConsentInfo = {email:string;clientName:string;clientId:string;redirectUri:string;resource:string;scope:string;endpointName:string;consentProof:string};
  const [verified,setVerified] = useState<{query:string;info:ConsentInfo}|null>(null);
  const [error,setError] = useState<string|null>(null);
  const [submitting,setSubmitting] = useState(false);
  const query = params.toString();
  const info = verified?.query === query ? verified.info : null;
  function consentBody(consentProof?:string) {
    const q = new URLSearchParams(query);
    return JSON.stringify({
      client_id:q.get('client_id') || '', redirect_uri:q.get('redirect_uri') || '',
      code_challenge:q.get('code_challenge') || '', code_challenge_method:q.get('code_challenge_method') || '',
      resource:q.get('resource') || undefined, scope:q.get('scope') || undefined,
      state:q.get('state') || undefined, consentProof,
    });
  }
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setVerified(null);
    setError(null);
    apiFetch<ConsentInfo>('/api/mcp/oauth/consent-info',{method:'POST',body:consentBody(),signal:controller.signal})
      .then(result=>{if(active)setVerified({query,info:result});})
      .catch(err=>{
        if(!active) return;
        if(err instanceof ApiClientError && err.status === 401) {
          router.replace('/auth?mode=signin&next='+encodeURIComponent('/oauth/consent?'+query));
        } else setError(err instanceof ApiClientError ? err.message : 'Unable to validate authorization request.');
      });
    return ()=>{active=false;controller.abort();};
  },[query,router]);

  async function decide(approve:boolean) {
    if (!info || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{redirectUrl:string}>(approve ? '/api/mcp/oauth/approve' : '/api/mcp/oauth/deny',{
        method:'POST', body:consentBody(info.consentProof),
      });
      window.location.assign(res.redirectUrl);
    } catch(err) {
      if (err instanceof ApiClientError && (err.status === 409 || err.status === 401 || err.status === 403)) {
        setVerified(null);
      }
      setError(err instanceof ApiClientError ? err.message : 'Authorization decision failed.');
      setSubmitting(false);
    }
  }

  return (
    <div className="bg-grid-subtle flex min-h-screen items-center justify-center bg-zinc-50 px-4 dark:bg-[#09090b]">
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-[#111114]">
        <div className="h-1 w-full bg-zinc-700" />
        <div className="p-8">
          <div className="flex items-center gap-3">
            <ActionBridgeLogo className="h-9 w-9 shadow-xs" />
            <div>
              <h1 className="text-lg font-semibold">Authorize MCP Client</h1>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Signed in as {info?.email ?? '—'}
              </p>
            </div>
          </div>

          <div className="mt-6 rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-sm dark:border-zinc-800 dark:bg-zinc-950/70">
            <div className="font-semibold">{info?.clientName ?? 'Authorization request'}</div>
            <div className="mt-1 font-mono text-xs text-zinc-500 dark:text-zinc-400">
              Client ID: {info?.clientId ?? '—'}
            </div>
            <div className="mt-3 space-y-1.5 text-xs">
              <div>Endpoint: {info?.endpointName ?? '—'}</div>
              <div>
                <span className="font-medium text-zinc-700 dark:text-zinc-300">Resource URI: </span>
                <span className="font-mono">{info?.resource ?? '—'}</span>
              </div>
              <div>
                <span className="font-medium text-zinc-700 dark:text-zinc-300">
                  Requested Scopes:{' '}
                </span>
                <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 font-mono text-indigo-600 dark:text-indigo-300">
                  {info?.scope ?? '—'}
                </span>
              </div>
              <div>
                <span className="font-medium text-zinc-700 dark:text-zinc-300">Redirect URI: </span>
                <span className="font-mono break-all text-zinc-500">{info?.redirectUri ?? '—'}</span>
              </div>
            </div>
          </div>

          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Client names are self-declared, not verified endorsements. Review the destination and permissions carefully. This token grants access only to tools enabled on your ActionBridge MCP endpoint.
              Third-party provider OAuth credentials remain encrypted and are never exposed to the
              client.
            </span>
          </div>

          {error && (
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
              {!info && (
                <button type="button" onClick={() => window.location.reload()} className="mt-2 block font-semibold underline underline-offset-2">
                  Reload and review
                </button>
              )}
            </div>
          )}

          <div className="mt-6 flex gap-3">
            <button
              type="button"
              onClick={() => info ? void decide(false) : router.replace("/overview")}
              disabled={submitting}
              className="flex-1 rounded-lg border border-zinc-300 py-2.5 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              {info ? 'Deny' : 'Return to workspace'}
            </button>
            <button
              type="button"
              disabled={submitting || !info}
              onClick={() => void decide(true)}
              className="flex-1 rounded-lg bg-zinc-800 py-2.5 text-sm font-semibold text-white hover:bg-zinc-700 disabled:opacity-50"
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
