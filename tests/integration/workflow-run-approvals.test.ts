import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { buildConnectionAad, providerConnections, workflowRuns, workflowStepRuns } from '@actionbridge/db';
import { SLACK_SCOPE_CHANNELS_READ, SLACK_SCOPE_CHAT_WRITE } from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

describe('Workflow per-run write approval',()=>{
  it('pauses before each write, authorizes exactly once, resumes without repeating completed steps and fails closed',async()=>{
    let loseResponse = false;
    const posts:Array<{channel:string;text:string}>=[];
    const bundle=await createTestServer({fetchImpl:async(input,init)=>{
      if(String(input)!=='https://slack.com/api/chat.postMessage') return new Response('Unknown test upstream',{status:404});
      const body=JSON.parse(String(init?.body??'{}')) as {channel:string;text:string};
      posts.push(body);
      if (loseResponse) throw new TypeError('lost response');
      return Response.json({ok:true,channel:body.channel,ts:'1700001234.0001',message:{text:body.text}});
    }});
    try {
      const base=bundle.baseUrl;
      const owner=await registerTestUser(base,{email:'run-approval-owner@example.com',name:'Owner',password:'StrongPassword123!'});
      const other=await registerTestUser(base,{email:'run-approval-other@example.com',name:'Other',password:'StrongPassword123!'});
      const key=encryptSecret('xoxb-test-only',buildConnectionAad(owner.userId,'slack'),parseKeyringFromEnv(bundle.server.ctx.env));
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId:owner.userId,provider:'slack',authMethod:'bot_token',status:'connected',scopes:[SLACK_SCOPE_CHANNELS_READ,SLACK_SCOPE_CHAT_WRITE],
        encryptedAccessToken:key.ciphertext,encryptionKeyVersion:key.keyVersion,
      });
      const headers=(user=owner)=>({'Content-Type':'application/json',Cookie:user.cookie,'X-CSRF-Token':user.csrfToken});
      const action=(id:string,text:string)=>({id,name:id,type:'action',provider:'slack',toolName:'slack_send_message',requireRunApproval:true,inputMapping:{channelId:'C123',text}});
      const steps=[{id:'format',name:'Format',type:'transform',outputTemplate:{message:'{{trigger.note}}'}},action('first','{{steps.format.data.message}}'),action('second','second')];
      const create=async(steps:unknown[],name='Review workflow')=>fetch(base+'/api/workflows',{method:'POST',headers:headers(),body:JSON.stringify({name,triggerType:'manual',steps,retryPolicy:{maxAttempts:1,backoffMs:10,backoffType:'fixed'}})});
      expect((await create([{...action('both','bad'),allowAutomatedWrite:true}])).status).toBe(400);
      expect((await create([{...action('read','bad'),toolName:'slack_list_conversations'}])).status).toBe(400);
      const fresh=await create(steps);
      expect(fresh.status).toBe(201);
      const {workflow}=await fresh.json() as {workflow:{id:string}};
      type Run={id:string;status:string;dispatchGeneration:number;attempt:number;errorMessage?:string};
      type Step={stepId:string;status:string;inputSnapshot:Record<string,unknown>;approvalHash?:string};
      const start=async()=>{
        const res=await fetch(base+'/api/workflows/'+workflow.id+'/run',{method:'POST',headers:headers(),body:JSON.stringify({payload:{note:'review this'}})});
        expect(res.status).toBe(200);
        return await res.json() as {run:Run;steps:Step[]};
      };
      const decide=(runId:string,stepId:string,decision:'approve'|'deny',user=owner)=>fetch(base+'/api/workflows/'+workflow.id+'/runs/'+runId+'/approval',{method:'POST',headers:headers(user),body:JSON.stringify({stepId,decision})});
      const read=async(id:string)=>(await bundle.dbHandle.db.select().from(workflowRuns).where(eq(workflowRuns.id,id)))[0]!;
      const first=await start();
      expect(first.run.status).toBe('awaiting_approval');
      expect(first.steps.find(x=>x.stepId==='first')).toMatchObject({status:'awaiting_approval',inputSnapshot:{channelId:'C123',text:'review this'}});
      expect(first.steps.find(x=>x.stepId==='first')).not.toHaveProperty('approvalHash');
      expect(posts).toHaveLength(0);
      const inbox=async(user=owner)=>{
        const response=await fetch(base+'/api/approvals?status=pending',{headers:{Cookie:user.cookie}});
        expect(response.status).toBe(200);
        return (await response.json() as {workflowApprovals:Array<Record<string,unknown>>}).workflowApprovals;
      };
      const count=async(user=owner)=>{
        const response=await fetch(base+'/api/workspace/status',{headers:{Cookie:user.cookie}});
        expect(response.status).toBe(200);
        return (await response.json() as {pendingApprovals:number}).pendingApprovals;
      };
      const pending=await inbox();
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({workflowId:workflow.id,runId:first.run.id,stepId:'first',argumentsPreview:{channelId:'C123',text:'review this'}});
      expect(pending[0]).not.toHaveProperty('approvalHash');
      expect(await inbox(other)).toEqual([]);
      expect(await count()).toBe(1);
      expect(await count(other)).toBe(0);
      expect((await decide(first.run.id,'first','approve',other)).status).toBe(404);
      expect((await decide(first.run.id,'second','approve')).status).toBe(409);
      const race=await Promise.all([decide(first.run.id,'first','approve'),decide(first.run.id,'first','approve')]);
      expect(race.map(x=>x.status).sort()).toEqual([200,409]);
      expect(posts.map(p=>p.text)).toEqual(['review this']);
      expect((await read(first.run.id)).status).toBe('awaiting_approval');
      expect((await bundle.server.ctx.workflowEngine.executeRun(first.run.id,0)).status).toBe('superseded');
      expect((await decide(first.run.id,'second','approve')).status).toBe(200);
      expect((await read(first.run.id))).toMatchObject({status:'succeeded',dispatchGeneration:2,attempt:3});
      expect(posts.map(p=>p.text)).toEqual(['review this','second']);
      expect(await inbox()).toEqual([]);
      expect(await count()).toBe(0);
      const finished=await bundle.dbHandle.db.select().from(workflowStepRuns).where(eq(workflowStepRuns.workflowRunId,first.run.id));
      expect(finished.find(s=>s.stepId==='format')?.attempt).toBe(1);
      expect(finished.find(s=>s.stepId==='first')?.approvalConsumedAt).toBeTruthy();
      expect((await decide(first.run.id,'second','approve')).status).toBe(409);
      const declined=await start();
      expect((await decide(declined.run.id,'first','deny')).status).toBe(200);
      expect((await read(declined.run.id)).status).toBe('failed');
      const history=async(user:typeof owner)=>(await fetch(base+'/api/approvals?status=history',{headers:{Cookie:user.cookie}})).json();
      const decisions=await history(owner);
      expect(decisions.workflowApprovals).toHaveLength(3);
      expect(decisions.workflowApprovals[0]).toMatchObject({runId:declined.run.id,stepStatus:'approval_denied'});
      expect((await history(other)).workflowApprovals).toEqual([]);
      const expired=await start();
      await bundle.dbHandle.db.update(workflowStepRuns).set({approvalExpiresAt:new Date(Date.now()-1000)}).where(eq(workflowStepRuns.workflowRunId,expired.run.id));
      // The timer can win the race against the decision.
      expect([200, 409]).toContain((await decide(expired.run.id,'first','approve')).status);
      expect((await read(expired.run.id)).status).toBe('failed');
      const unattended = await start();
      await bundle.dbHandle.db.update(workflowStepRuns).set({ approvalExpiresAt: new Date(0) })
        .where(eq(workflowStepRuns.workflowRunId, unattended.run.id));
      await expect.poll(async () => (await read(unattended.run.id)).status, { timeout: 10000 }).toBe('failed');
      expect((await decide(unattended.run.id,'first','approve')).status).toBe(409);
      loseResponse = true;
      const uncertain = await start();
      expect((await decide(uncertain.run.id, 'first', 'approve')).status).toBe(200);
      expect((await read(uncertain.run.id)).status).toBe('needs_review');
      expect((await decide(uncertain.run.id, 'first', 'approve')).status).toBe(409);
      const changed=await start();
      const updated=await fetch(base+'/api/workflows/'+workflow.id,{method:'PATCH',headers:headers(),body:JSON.stringify({steps:[...steps.slice(0,2),action('second','changed')]})});
      expect(updated.status).toBe(200);
      expect((await decide(changed.run.id,'first','approve')).status).toBe(200);
      expect((await read(changed.run.id)).status).toBe('failed');
      expect(posts).toHaveLength(3);
    } finally {await bundle.close();}
  });
});
