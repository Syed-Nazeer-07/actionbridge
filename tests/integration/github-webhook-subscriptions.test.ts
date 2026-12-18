import { createHmac } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { describe,expect,it } from 'vitest';
import { buildConnectionAad,githubWebhookSubscriptions,providerConnections,rotateEncryptedGitHubWebhooks } from '@actionbridge/db';
import { encryptSecret,parseKeyringFromEnv } from '@actionbridge/shared';
import { createTestServer,registerTestUser } from './helpers.js';

describe('Registered GitHub Issues webhook',()=>{
  it('verifies ownership and signature, deduplicates signed bodies, isolates tenants and revokes endpoints',async()=>{
    let ownerAdmin=true,upstreamCalls=0,repositoryId=12345;
    const bundle=await createTestServer({fetchImpl:async(input,init)=>{
      if(String(input)!=='https://api.github.com/repos/acme/project')return new Response('Unexpected upstream',{status:404});
      upstreamCalls++;
      const token=new Headers(init?.headers).get('Authorization');
      return Response.json({id:repositoryId,full_name:'acme/project',permissions:{admin:token==='Bearer owner-test-token'&&ownerAdmin}});
    }});
    try{
      const owner=await registerTestUser(bundle.baseUrl,{email:'registered-owner@example.com',name:'Owner',password:'StrongPassword123!'});
      const other=await registerTestUser(bundle.baseUrl,{email:'registered-other@example.com',name:'Other',password:'StrongPassword123!'});
      const keyring=parseKeyringFromEnv(bundle.server.ctx.env);
      for(const [user,token] of [[owner,'owner-test-token'],[other,'other-test-token']] as const){
        const encrypted=encryptSecret(token,buildConnectionAad(user.userId,'github'),keyring);
        await bundle.dbHandle.db.insert(providerConnections).values({userId:user.userId,provider:'github',authMethod:'pat',status:'connected',scopes:['repo'],
          encryptedAccessToken:encrypted.ciphertext,encryptionKeyVersion:encrypted.keyVersion});
      }
      const headers=(user=owner)=>({'Content-Type':'application/json',Cookie:user.cookie,'X-CSRF-Token':user.csrfToken});
      const create=(user=owner,config:Record<string,unknown>={sourceMode:'registered',event:'issues',action:'opened'})=>fetch(bundle.baseUrl+'/api/workflows',{method:'POST',headers:headers(user),body:JSON.stringify({
        name:'Signed issues',triggerType:'webhook_github',triggerConfig:config,steps:[{id:'format',name:'Issue',type:'transform',outputTemplate:{title:'{{trigger.issue.title}}'}}],
      })});
      const workflow=async(response:Response)=>{expect(response.status).toBe(201);return (await response.json() as {workflow:{id:string}}).workflow.id;};
      expect((await create(owner,{sourceMode:'registered',event:'push'})).status).toBe(400);
      const id=await workflow(await create()),otherId=await workflow(await create(other)),mismatchId=await workflow(await create(owner,{sourceMode:'registered',event:'issues',repositoryId:'999'}));
      const register=(workflowId:string,user=owner)=>fetch(bundle.baseUrl+'/api/workflows/'+workflowId+'/github-webhook',{method:'POST',headers:headers(user),body:JSON.stringify({repository:'acme/project'})});
      const view=(workflowId:string,user=owner)=>fetch(bundle.baseUrl+'/api/workflows/'+workflowId+'/github-webhook',{headers:{Cookie:user.cookie}});
      const revoke=(workflowId:string,user=owner)=>fetch(bundle.baseUrl+'/api/workflows/'+workflowId+'/github-webhook',{method:'DELETE',headers:{Cookie:user.cookie,'X-CSRF-Token':user.csrfToken}});
      expect((await register(id,other)).status).toBe(404);
      expect((await register(otherId,other)).status).toBe(403);
      expect((await register(mismatchId)).status).toBe(403);
      const result=await register(id);
      expect(result.status).toBe(201);
      type Registration={subscription:{id:string;repositoryId:string;url:string};plainToken:string};
      const created=await result.json() as Registration;
      expect(created.subscription.repositoryId).toBe('12345');
      expect(created.plainToken).toMatch(/^[a-f0-9]{64}$/);
      const [stored]=await bundle.dbHandle.db.select().from(githubWebhookSubscriptions).where(eq(githubWebhookSubscriptions.id,created.subscription.id));
      expect(stored?.encryptedSecret).not.toBe(created.plainToken);
      expect((await register(id)).status).toBe(409);
      expect((await view(id,other)).status).toBe(404);
      expect((await revoke(id,other)).status).toBe(404);
      const status=await view(id);expect(status.headers.get('cache-control')).toContain('no-store');
      const visible=await status.json() as {subscription:Record<string,unknown>};
      expect(visible.subscription).not.toHaveProperty('encryptedSecret');
      expect(JSON.stringify(visible)).not.toContain(created.plainToken);
      const issue=(repo=12345,action='opened',title='Hello')=>JSON.stringify({action,repository:{id:repo,full_name:'acme/project'},issue:{id:77,title}});
      const send=(registration:Registration,body:string,event='issues',delivery='delivery',valid=true)=>fetch(bundle.baseUrl+'/api/webhooks/github/'+registration.subscription.id,{
        method:'POST',headers:{'Content-Type':'application/json','X-GitHub-Event':event,'X-GitHub-Delivery':delivery,
          'X-Hub-Signature-256':valid?'sha256='+createHmac('sha256',registration.plainToken).update(body).digest('hex'):'sha256='+'0'.repeat(64)},body,
      });
      const readRuns=async()=>{const response=await fetch(bundle.baseUrl+'/api/workflows/'+id+'/runs',{headers:{Cookie:owner.cookie}});return (await response.json() as {runs:unknown[]}).runs;};
      const before=upstreamCalls;
      expect((await send(created,issue(),'issues','bad',false)).status).toBe(403);
      expect((await send(created,issue(999))).status).toBe(403);
      expect(upstreamCalls).toBe(before);
      expect((await send(created,JSON.stringify({repository:{id:12345}}),'ping')).status).toBe(200);
      expect(await readRuns()).toHaveLength(0);
      // The legacy operator route cannot double-dispatch registered workflows.
      bundle.server.ctx.env.GITHUB_WEBHOOK_OWNER_BINDINGS=JSON.stringify({'12345':owner.userId});
      const legacyBody=issue();
      expect((await fetch(bundle.baseUrl+'/api/webhooks/github',{method:'POST',headers:{'Content-Type':'application/json','X-GitHub-Event':'issues','X-GitHub-Delivery':'legacy','X-Hub-Signature-256':'sha256='+createHmac('sha256','test-github-webhook-secret').update(legacyBody).digest('hex')},body:legacyBody})).status).toBe(200);
      expect(await readRuns()).toHaveLength(0);
      expect((await send(created,issue())).status).toBe(200);
      expect((await send(created,issue(),'issues','different-unsigned-delivery')).status).toBe(200);
      expect((await send(created,issue(12345,'closed'))).status).toBe(200);
      expect(await readRuns()).toHaveLength(1);
      ownerAdmin=false;
      expect((await send(created,issue(12345,'opened','Permission lost'))).status).toBe(403);
      ownerAdmin=true;repositoryId=999;
      expect((await send(created,issue(12345,'opened','Repository ID changed'))).status).toBe(403);
      repositoryId=12345;
      expect((await revoke(id)).status).toBe(200);
      expect((await send(created,issue())).status).toBe(403);
      const rotated=await (await register(id)).json() as Registration;
      expect(rotated.plainToken).not.toBe(created.plainToken);
      expect(rotated.subscription.id).not.toBe(created.subscription.id);
      expect((await send(rotated,issue())).status).toBe(200);
      expect(await readRuns()).toHaveLength(1);
      expect((await send(rotated,issue(12345,'opened','New issue event'))).status).toBe(200);
      expect(await readRuns()).toHaveLength(2);
      // Rotation preserves the identity and envelope; production removes old
      // keys only after all secret families have been rotated.
      const nextVersion=keyring.activeVersion+1,nextKeyring={activeVersion:nextVersion,keys:new Map(keyring.keys)};
      nextKeyring.keys.set(nextVersion,Buffer.alloc(32,42));
      expect((await rotateEncryptedGitHubWebhooks(bundle.dbHandle.db,nextKeyring)).rotatedCount).toBe(1);
      const [changed]=await bundle.dbHandle.db.select().from(githubWebhookSubscriptions).where(eq(githubWebhookSubscriptions.id,rotated.subscription.id));
      expect(changed?.encryptionKeyVersion).toBe(nextVersion);
    }finally{await bundle.close();}
  });
});
