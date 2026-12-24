import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { buildConnectionAad, mcpAccessTokens, providerConnections } from '@actionbridge/db';
import { GITHUB_SCOPE_READ_USER, GITHUB_SCOPE_REPO } from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

describe('Individual MCP agent credentials', () => {
  it('isolates discovery, server execution, active profile edits and serialized call caps', async () => {
    let reads = 0;
    const fetchImpl:typeof fetch = async input => {
      if (String(input) !== 'https://api.github.com/repos/acme/demo') return new Response('Unknown test upstream',{status:404});
      reads++;
      return Response.json({id:10,full_name:'acme/demo',private:false,default_branch:'main',stargazers_count:1});
    };
    const bundle = await createTestServer({fetchImpl});
    try {
      const base = bundle.baseUrl;
      const owner = await registerTestUser(base,{email:'agent-owner@example.com',name:'Agent owner',password:'StrongPassword123!'});
      const other = await registerTestUser(base,{email:'agent-other@example.com',name:'Other owner',password:'StrongPassword123!'});
      const key = encryptSecret('isolated-test-provider-token',buildConnectionAad(owner.userId,'github'),parseKeyringFromEnv(bundle.server.ctx.env));
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId:owner.userId,provider:'github',authMethod:'oauth2',status:'connected',
        scopes:[GITHUB_SCOPE_READ_USER,GITHUB_SCOPE_REPO],encryptedAccessToken:key.ciphertext,encryptionKeyVersion:key.keyVersion,
      });
      const headers = (user=owner)=>({'Content-Type':'application/json',Cookie:user.cookie,'X-CSRF-Token':user.csrfToken});
      const mint = async (name:string,allowedTools:string[]|null,maxCallsPerMinute:number|null)=>{
        const r=await fetch(base+'/api/mcp/tokens',{method:'POST',headers:headers(),body:JSON.stringify({name,scopes:['mcp:read'],allowedProviders:['github'],allowedTools,maxCallsPerMinute})});
        expect(r.status).toBe(201);
        return await r.json() as {token:{id:string;allowedTools:string[]|null;maxCallsPerMinute:number|null};plainToken:string};
      };
      const limited=await mint('Limited reader',['github_get_repository'],1);
      const inherited=await mint('Inherited reader',null,null);
      const edit=(id:string,allowedTools:string[]|null,maxCallsPerMinute:number|null,user=owner)=>
        fetch(base+'/api/mcp/tokens/'+id+'/profile',{method:'PATCH',headers:headers(user),body:JSON.stringify({allowedTools,maxCallsPerMinute})});
      expect((await edit(limited.token.id,null,null,other)).status).toBe(404);
      expect((await edit(limited.token.id,['unknown_tool'],1)).status).toBe(400);
      const client=new Client({name:'agent-profile-test',version:'1.0.0'},{capabilities:{}});
      const transport=new StreamableHTTPClientTransport(new URL(base+'/mcp'),{authProvider:{token:async()=>limited.plainToken}});
      await client.connect(transport);
      expect((await client.listTools({cacheMode:'bypass'})).tools.map(t=>t.name)).toEqual(['github_get_repository']);
      const inspect = async (agent:string, user=owner) => fetch(base+'/api/mcp/endpoints/'+user.endpointId+'/diagnostics?agent='+agent,{headers:headers(user)});
      expect((await inspect(limited.token.id,other)).status).toBe(404);
      expect(await (await inspect(limited.token.id)).json()).toMatchObject({diagnostics:{discoverableTools:['github_get_repository']}});
      const params={userId:owner.userId,endpointId:owner.endpointId,source:'mcp' as const,toolName:'github_get_repository',rawArguments:{owner:'acme',repo:'demo'}};
      const execute=(id:string)=>bundle.server.ctx.toolEngine.executeTool({...params,mcpTokenId:id});
      const race=await Promise.allSettled([execute(limited.token.id),execute(limited.token.id)]);
      expect(race.filter(r=>r.status==='fulfilled')).toHaveLength(1);
      const denied=race.find(r=>r.status==='rejected');
      expect(denied).toMatchObject({status:'rejected',reason:{code:'RATE_LIMITED'}});
      expect(reads).toBe(1);
      expect((await execute(inherited.token.id)).ok).toBe(true);
      expect(reads).toBe(2);
      expect((await edit(limited.token.id,[],null)).status).toBe(200);
      expect((await client.listTools({cacheMode:'bypass'})).tools).toHaveLength(0);
      expect(await (await inspect(limited.token.id)).json()).toMatchObject({diagnostics:{discoverableTools:[]}});
      await expect(execute(limited.token.id)).rejects.toMatchObject({code:'FORBIDDEN'});
      expect(reads).toBe(2);
      expect((await edit(limited.token.id,['github_get_repository'],1)).status).toBe(200);
      // Reset the persisted window to test elapsed-window behavior without sleeping.
      await bundle.dbHandle.db.update(mcpAccessTokens).set({rateWindowStartedAt:new Date(Date.now()-61_000)}).where(eq(mcpAccessTokens.id,limited.token.id));
      expect((await execute(limited.token.id)).ok).toBe(true);
      expect(reads).toBe(3);
      const revoked=await fetch(base+'/api/mcp/tokens/'+limited.token.id,{method:'DELETE',headers:{Cookie:owner.cookie,'X-CSRF-Token':owner.csrfToken}});
      expect(revoked.status).toBe(200);
      expect((await edit(limited.token.id,null,null)).status).toBe(404);
      await expect(execute(limited.token.id)).rejects.toMatchObject({code:'FORBIDDEN'});
      await client.close();
    } finally {await bundle.close();}
  });
});
