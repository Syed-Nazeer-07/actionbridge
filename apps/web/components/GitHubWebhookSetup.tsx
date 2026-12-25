'use client';

import { useState } from 'react';
import { useConfirm } from '@/components/app/ConfirmProvider';
import { ApiClientError,apiFetch } from '@/lib/api';

interface Subscription {
  id:string;workflowId:string;repositoryId:string;repositoryName:string;url:string;createdAt:string;lastVerifiedAt:string|null;
}

export function GitHubWebhookSetup({workflowId,registeredMode}:{workflowId:string;registeredMode:boolean}){
  const confirm=useConfirm();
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
    if(busy)return;
    if(!(await confirm({title:'Revoke this endpoint?',body:'Revoke this signing credential? Future deliveries will be rejected. Already queued runs are not cancelled.',action:'Revoke',cancel:'Keep it',danger:true})))return;
    setBusy(true);setError(null);setPlainToken(null);
    try{await apiFetch(base,{method:'DELETE'});setSubscription(null);}
    catch(err){handleError(err);}finally{setBusy(false);}
  };
  return <section className="w-full rounded-[12px] border border-[var(--ab-border)] p-3">
    <div className="ws-between">
      <div><h4 className="font-semibold">GitHub webhook setup</h4><p className="ws-small ws-muted">{registeredMode?'Verify a repository and generate a dedicated signed endpoint.':'Operator-managed trigger. Registered endpoints are inactive in this mode.'}</p></div>
      <button type="button" disabled={busy} onClick={openSetup} className="ws-btn ws-btn-sm">{open?'Close setup':'Manage webhook'}</button>
    </div>
    {open&&<div className="ws-stack mt-3 border-t border-[var(--ab-border)] pt-3">
      {busy&&<p role="status" className="ws-small ws-muted">Checking webhook configuration…</p>}
      {error&&<div role="alert" className="ws-notice" data-tone="deny">{error} <button type="button" className="underline" disabled={busy} onClick={()=>void refresh()}>Refresh</button></div>}
      {loaded&&!subscription&&<div className="ws-stack !gap-2">
        {registeredMode?<><label className="ws-field">GitHub repository (owner/name)<input value={repository} onChange={e=>setRepository(e.target.value)} placeholder="owner/repository" className="ws-input" /></label>
          <p className="text-xs text-[var(--ab-muted-text)]">Connect GitHub first. Registration requires administrator access to the repository. No webhook is installed in GitHub on your behalf.</p>
          <button type="button" disabled={busy||!repository.trim()} onClick={()=>void register()} className="ws-btn ws-btn-pri self-start">Verify repository and generate webhook</button></>:<p className="ws-small">Edit this automation and select Registered GitHub Issues before creating a dedicated endpoint.</p>}
      </div>}
      {loaded&&subscription&&<div className="ws-stack">
        <p className="ws-break font-semibold">{subscription.repositoryName} <span className="ws-small ws-muted">(ID {subscription.repositoryId})</span></p>
        <p className="text-xs text-[var(--ab-muted-text)]">Ownership last verified: {subscription.lastVerifiedAt?new Date(subscription.lastVerifiedAt).toLocaleString():'Not yet verified'}. This is not proof of a successful event delivery.</p>
        <label className="ws-field">Payload URL<input readOnly value={subscription.url} className="ws-input ws-mono" onFocus={event=>event.target.select()}/></label>
        {plainToken!==null?<div className="ws-notice ws-stack !gap-2" data-tone="wait">
          <label className="ws-field">Signing secret — shown once<input readOnly value={plainToken} className="ws-input ws-mono" onFocus={event=>event.target.select()}/></label>
          <p className="ws-small">Copy this into GitHub’s Secret field before closing setup. Do not share it. To replace a lost secret, revoke this endpoint and register again.</p>
          <button type="button" onClick={()=>setPlainToken(null)} className="ws-btn ws-btn-sm self-start">Hide secret</button>
        </div>:<p className="ws-small ws-muted">The signing secret is only shown at creation. Revoke and register again if you lost it.</p>}
        <ol className="ws-small ws-muted list-decimal space-y-1 pl-4"><li>In the repository settings, open Webhooks and choose Add webhook.</li><li>Use the payload URL above, application/json content type, and the generated secret.</li><li>Select individual events: Issues only. Keep the webhook active and save.</li></ol>
        <p className="ws-small ws-muted">GitHub administration is verified again on delivery; a revoked or inaccessible repository fails closed. Existing queued runs are not cancelled by revocation.</p>
        <button type="button" disabled={busy} onClick={()=>void revoke()} className="ws-btn ws-btn-bad self-start">Revoke endpoint</button>
      </div>}
    </div>}
  </section>;
}
