'use client';

import { useState } from 'react';
import { ApiClientError,apiFetch } from '@/lib/api';

interface Subscription {
  id:string;workflowId:string;repositoryId:string;repositoryName:string;url:string;createdAt:string;lastVerifiedAt:string|null;
}

export function GitHubWebhookSetup({workflowId,registeredMode}:{workflowId:string;registeredMode:boolean}){
  const [open,setOpen]=useState(false);
  const [subscription,setSubscription]=useState<Subscription|null>(null);
  const [loaded,setLoaded]=useState(false);
  const [repository,setRepository]=useState('');
  const [plainToken,setPlainToken]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const base='/api/workflows/'+workflowId+'/github-webhook';
  const handleError=(err:unknown)=>setError(err instanceof ApiClientError?err.message:'Unable to manage this webhook. Try again.');
  const refresh=async()=>{
    setBusy(true);setError(null);setLoaded(false);
    try{const response=await apiFetch<{subscription:Subscription|null}>(base);setSubscription(response.subscription);setLoaded(true);}
    catch(err){handleError(err);}finally{setBusy(false);}
  };
  const openSetup=()=>{
    if(open){setOpen(false);setPlainToken(null);return;}
    setOpen(true);void refresh();
  };
  const register=async()=>{
    if(busy||!loaded||!registeredMode||!repository.trim())return;
    setBusy(true);setError(null);
    try{
      const result=await apiFetch<{subscription:Subscription;plainToken:string}>(base,{method:'POST',body:JSON.stringify({repository})});
      setSubscription(result.subscription);setPlainToken(result.plainToken);
    }catch(err){handleError(err);}finally{setBusy(false);}
  };
  const revoke=async()=>{
    if(busy||!window.confirm('Revoke this signing credential? Future deliveries will be rejected. Already queued runs are not cancelled.'))return;
    setBusy(true);setError(null);setPlainToken(null);
    try{await apiFetch(base,{method:'DELETE'});setSubscription(null);}
    catch(err){handleError(err);}finally{setBusy(false);}
  };
  return <section className="mt-4 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h4 className="text-sm font-semibold">GitHub webhook setup</h4><p className="text-xs text-[var(--ab-muted-text)]">{registeredMode?'Verify a repository and generate a dedicated signed endpoint.':'Operator-managed trigger. Registered endpoints are inactive in this mode.'}</p></div>
      <button type="button" disabled={busy} onClick={openSetup} className="ab-secondary-button text-xs">{open?'Close setup':'Manage webhook'}</button>
    </div>
    {open&&<div className="mt-3 space-y-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
      {busy&&<p role="status" className="text-xs text-zinc-500">Checking webhook configuration…</p>}
      {error&&<div role="alert" className="text-xs text-rose-600 dark:text-rose-300">{error} <button type="button" className="underline" disabled={busy} onClick={()=>void refresh()}>Refresh</button></div>}
      {loaded&&!subscription&&<div className="space-y-2">
        {registeredMode?<><label className="block text-xs font-medium">GitHub repository (owner/name)<input value={repository} onChange={e=>setRepository(e.target.value)} placeholder="owner/repository" className="mt-1 w-full rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700" /></label>
          <p className="text-xs text-[var(--ab-muted-text)]">Connect GitHub first. Registration requires administrator access to the repository. No webhook is installed in GitHub on your behalf.</p>
          <button type="button" disabled={busy||!repository.trim()} onClick={()=>void register()} className="ab-primary-button text-xs disabled:opacity-50">Verify repository and generate webhook</button></>:<p className="text-xs">Edit this workflow and select Registered GitHub Issues before creating a dedicated endpoint.</p>}
      </div>}
      {loaded&&subscription&&<div className="space-y-3">
        <p className="text-sm font-medium break-all">{subscription.repositoryName} <span className="text-xs font-normal text-zinc-500">(ID {subscription.repositoryId})</span></p>
        <p className="text-xs text-[var(--ab-muted-text)]">Ownership last verified: {subscription.lastVerifiedAt?new Date(subscription.lastVerifiedAt).toLocaleString():'Not yet verified'}. This is not proof of a successful event delivery.</p>
        <label className="block text-xs font-medium">Payload URL<input readOnly value={subscription.url} className="mt-1 w-full rounded-lg border border-zinc-300 bg-transparent px-3 py-2 font-mono text-xs dark:border-zinc-700" onFocus={event=>event.target.select()}/></label>
        {plainToken!==null?<div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
          <label className="block text-xs font-semibold">Signing secret — shown once<input readOnly value={plainToken} className="mt-1 w-full rounded border border-amber-400 bg-white px-2 py-2 font-mono text-xs text-zinc-900" onFocus={event=>event.target.select()}/></label>
          <p className="text-xs">Copy this into GitHub’s Secret field before closing setup. Do not share it. To replace a lost secret, revoke this endpoint and register again.</p>
          <button type="button" onClick={()=>setPlainToken(null)} className="ab-secondary-button text-xs">Hide secret</button>
        </div>:<p className="text-xs text-[var(--ab-muted-text)]">The signing secret is only shown at creation. Revoke and register again if you lost it.</p>}
        <ol className="list-decimal space-y-1 pl-4 text-xs text-[var(--ab-muted-text)]"><li>In the repository settings, open Webhooks and choose Add webhook.</li><li>Use the payload URL above, application/json content type, and the generated secret.</li><li>Select individual events: Issues only. Keep the webhook active and save.</li></ol>
        <p className="text-xs text-zinc-500">GitHub administration is verified again on delivery; a revoked or inaccessible repository fails closed. Existing queued runs are not cancelled by revocation.</p>
        <button type="button" disabled={busy} onClick={()=>void revoke()} className="rounded-lg border border-rose-300 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-800 dark:text-rose-300">Revoke endpoint</button>
      </div>}
    </div>}
  </section>;
}
