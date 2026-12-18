import { describe, expect, it } from 'vitest';
import { executionLogs } from '@actionbridge/db';
import { createTestServer, registerTestUser } from './helpers.js';

describe('Agent activity attribution',()=>{
  it('attributes historical activity to owned credentials, filters and never returns token material',async()=>{
    const bundle=await createTestServer();
    try {
      const base=bundle.baseUrl;
      const owner=await registerTestUser(base,{email:'agent-activity-owner@example.com',name:'Owner',password:'StrongPassword123!'});
      const other=await registerTestUser(base,{email:'agent-activity-other@example.com',name:'Other',password:'StrongPassword123!'});
      const headers=(user=owner)=>({'Content-Type':'application/json',Cookie:user.cookie,'X-CSRF-Token':user.csrfToken});
      const mint=async(name:string,user=owner)=>{
        const r=await fetch(base+'/api/mcp/tokens',{method:'POST',headers:headers(user),body:JSON.stringify({name,scopes:['mcp:read']})});
        expect(r.status).toBe(201);
        return await r.json() as {token:{id:string};plainToken:string};
      };
      const first=await mint('Reader one');
      const second=await mint('Reader two');
      const outsider=await mint('Other account private agent',other);
      const insert=async(tokenId:string,user=owner,status:'success'|'denied'='success')=>{
        await bundle.dbHandle.db.insert(executionLogs).values({
          userId:user.userId,endpointId:user.endpointId,mcpTokenId:tokenId,source:'mcp',
          provider:'github',toolName:'github_get_repository',actionType:'read',status,durationMs:12,
          requestSummary:{owner:'test'},responseSummary:{result:'test'},errorCode:status==='denied'?'FORBIDDEN':null,
          correlationId:tokenId,
        });
      };
      await insert(first.token.id);
      await insert(second.token.id,owner,'denied');
      await insert(outsider.token.id,other);
      const revoked=await fetch(base+'/api/mcp/tokens/'+first.token.id,{method:'DELETE',headers:{Cookie:owner.cookie,'X-CSRF-Token':owner.csrfToken}});
      expect(revoked.status).toBe(200);
      const get=async(query:string,user=owner)=>fetch(base+'/api/activity?'+query,{headers:headers(user)});
      const all=await get('source=mcp');
      expect(all.status).toBe(200);
      const text=await all.text();
      expect(text).not.toContain(first.plainToken);
      expect(text).not.toContain('tokenHash');
      expect(text).not.toContain('tokenPrefix');
      expect(text).not.toContain('Other account private agent');
      const payload=JSON.parse(text) as {logs:Array<{agentId:string;agentName:string}>;agents:Array<{id:string;name:string;revokedAt:string|null}>};
      expect(payload.logs).toHaveLength(2);
      expect(payload.logs).toEqual(expect.arrayContaining([expect.objectContaining({agentId:first.token.id,agentName:'Reader one'}),expect.objectContaining({agentId:second.token.id,agentName:'Reader two'})]));
      expect(payload.agents.find(a=>a.id===first.token.id)?.revokedAt).toBeTruthy();
      const filter=await get('agentId='+first.token.id);
      expect((await filter.json() as {logs:unknown[]}).logs).toHaveLength(1);
      const foreign=await get('agentId='+outsider.token.id);
      expect((await foreign.json() as {logs:unknown[]}).logs).toHaveLength(0);
      const byName=await get('q='+encodeURIComponent('Reader two'));
      expect((await byName.json() as {logs:unknown[]}).logs).toHaveLength(1);
      const byCode=await get('q=FORBIDDEN');
      expect((await byCode.json() as {logs:unknown[]}).logs).toHaveLength(1);
      expect((await get('agentId=bad')).status).toBe(400);
      expect((await get('limit=NaN')).status).toBe(400);
      const summary=await get('view=summary&agentId='+first.token.id);
      const summaryData=await summary.json() as {logs:Array<Record<string,unknown>>};
      expect(summaryData.logs[0]).not.toHaveProperty('requestSummary');
      expect(summaryData.logs[0]).not.toHaveProperty('responseSummary');
    } finally {await bundle.close();}
  });
});
