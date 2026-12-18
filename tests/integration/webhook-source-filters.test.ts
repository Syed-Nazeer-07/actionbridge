import { createHmac } from 'node:crypto';
import { describe,expect,it } from 'vitest';
import { createTestServer,registerTestUser } from './helpers.js';

describe('Webhook resource filters',()=>{
  it('matches only configured sources inside the trusted owner boundary',async()=>{
    const bundle=await createTestServer();
    try {
      const owner=await registerTestUser(bundle.baseUrl,{email:'filters-owner@example.com',name:'Owner',password:'StrongPassword123!'});
      const other=await registerTestUser(bundle.baseUrl,{email:'filters-other@example.com',name:'Other',password:'StrongPassword123!'});
      bundle.server.ctx.env.GITHUB_WEBHOOK_OWNER_BINDINGS=JSON.stringify({'100':owner.userId,'200':owner.userId,'300':other.userId});
      bundle.server.ctx.env.SLACK_WEBHOOK_OWNER_BINDINGS=JSON.stringify({T100:owner.userId,T200:owner.userId,T300:other.userId});
      const headers=(user=owner)=>({'Content-Type':'application/json',Cookie:user.cookie,'X-CSRF-Token':user.csrfToken});
      const create=(triggerType:string,triggerConfig:Record<string,unknown>,user=owner)=>fetch(bundle.baseUrl+'/api/workflows',{method:'POST',headers:headers(user),body:JSON.stringify({
        name:'Resource filter',triggerType,triggerConfig,steps:[{id:'format',name:'Format',type:'transform',outputTemplate:{received:true}}],
      })});
      const id=async(res:Response)=>{expect(res.status).toBe(201);return (await res.json() as {workflow:{id:string}}).workflow.id;};
      const gh=await id(await create('webhook_github',{repositoryId:'100',event:'issues',action:'opened'}));
      const slack=await id(await create('webhook_slack',{teamId:'T100',channelId:'C100',eventType:'message'}));
      const forbiddenGh=await id(await create('webhook_github',{repositoryId:'100'},other));
      const forbiddenSlack=await id(await create('webhook_slack',{teamId:'T100'},other));
      expect((await create('webhook_github',{repositoryId:'not-an-id'})).status).toBe(400);
      expect((await create('webhook_slack',{teamId:'T100',channelId:[]})).status).toBe(400);
      expect((await fetch(bundle.baseUrl+'/api/workflows/'+gh,{method:'PATCH',headers:headers(),body:JSON.stringify({triggerConfig:{repositoryId:'*'}})})).status).toBe(400);
      const sendGitHub=(repo:number,delivery:string,action='opened')=>{
        const body=JSON.stringify({action,repository:{id:repo,full_name:'same/display-name'}});
        return fetch(bundle.baseUrl+'/api/webhooks/github',{method:'POST',headers:{
          'Content-Type':'application/json','X-GitHub-Event':'issues','X-GitHub-Delivery':delivery,
          'X-Hub-Signature-256':'sha256='+createHmac('sha256','test-github-webhook-secret').update(body).digest('hex'),
        },body});
      };
      const sendSlack=(team:string,channel:string|undefined,eventId:string)=>{
        const body=JSON.stringify({type:'event_callback',team_id:team,event_id:eventId,event:{type:'message',channel,text:'hello'}});
        const timestamp=String(Math.floor(Date.now()/1000));
        return fetch(bundle.baseUrl+'/api/webhooks/slack',{method:'POST',headers:{
          'Content-Type':'application/json','X-Slack-Request-Timestamp':timestamp,
          'X-Slack-Signature':'v0='+createHmac('sha256','test-slack-signing-secret').update('v0:'+timestamp+':'+body).digest('hex'),
        },body});
      };
      for(const request of [()=>sendGitHub(200,'g-other'),()=>sendGitHub(300,'g-other-tenant'),()=>sendGitHub(100,'g-action','closed'),()=>sendGitHub(100,'g-allowed'),()=>sendGitHub(100,'g-allowed'),
        ()=>sendSlack('T200','C100','s-workspace'),()=>sendSlack('T100','C200','s-channel'),()=>sendSlack('T100',undefined,'s-missing'),()=>sendSlack('T300','C100','s-other-tenant'),()=>sendSlack('T100','C100','s-allowed'),()=>sendSlack('T100','C100','s-allowed')]){
        expect((await request()).status).toBe(200);
      }
      const runs=async(workflowId:string,user=owner)=>{
        const response=await fetch(bundle.baseUrl+'/api/workflows/'+workflowId+'/runs',{headers:{Cookie:user.cookie}});
        expect(response.status).toBe(200);
        return (await response.json() as {runs:Array<{status:string}>}).runs;
      };
      expect(await runs(gh)).toMatchObject([{status:'succeeded'}]);
      expect(await runs(gh)).toHaveLength(1);
      expect(await runs(slack)).toHaveLength(1);
      expect(await runs(forbiddenGh,other)).toEqual([]);
      expect(await runs(forbiddenSlack,other)).toEqual([]);
    } finally {await bundle.close();}
  });
});
