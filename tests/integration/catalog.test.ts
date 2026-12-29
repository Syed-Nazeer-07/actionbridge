import { expect, it } from 'vitest';
import { createDefaultProviderRegistry } from '@actionbridge/providers';
import { WORKFLOW_TEMPLATES } from '@actionbridge/workflows';

const registry = createDefaultProviderRegistry();
const item = { id:'one', name:'Demo', secret:'omit-me' };
const scenarios = {
  vercel: [{user:item},{projects:[item]},'api.vercel.com'],
  netlify:[item,[item],'api.netlify.com'],
  railway:[{data:{me:item}},{data:{projects:{edges:[{node:item}]}}},'backboard.railway.com'],
  linear:[{data:{viewer:item}},{data:{teams:{nodes:[item]}}},'api.linear.app'],
  jira:[{accountId:'one',displayName:'Demo'},{values:[item]},'api.atlassian.com'],
  trello:[{id:'one',fullName:'Demo'},[item],'api.trello.com'],
  gmail:[{emailAddress:'tester@example.org'},{labels:[item]},'gmail.googleapis.com'],
  outlook:[item,{value:[{...item,displayName:'Demo'}]},'graph.microsoft.com'],
} as const;
for (const provider of Object.keys(scenarios) as Array<keyof typeof scenarios>) {
  it('validates and limits '+provider+' discovery',async()=>{
    const [profile,payload,host]=scenarios[provider];
    let calls=0;
    const fetchImpl:typeof fetch=async(url,init)=>{
      expect(new URL(String(url)).hostname).toBe(host);
      expect(init?.redirect).toBe('error');
      expect(String(url)).not.toContain('secret-token');
      return Response.json(calls++===0?profile:payload);
    };
    const adapter=registry.getProvider(provider)!;
    const token=provider==='jira'?'00000000-0000-0000-0000-000000000000:a@b.co:secret-token':provider==='trello'?'key:secret-token':'secret-token';
    const credentials={authMethod:adapter.buildAuthorizeUrl?'oauth2' as const:'pat' as const,accessToken:token,scopes:adapter.getOAuthConfigStatus().defaultScopes,metadata:{}};
    const account=await adapter.validateCredentials(credentials,fetchImpl);
    const tool=adapter.getTools()[0]!;
    expect(account.scopes).toEqual(expect.arrayContaining(tool.requiredScopes));
    expect(tool.actionType).toBe('read');
    const data=await tool.execute({}, {userId:'test',connectionId:'test',correlationId:'test',credentials,fetchImpl,env:{}});
    expect(data.items).toHaveLength(1);
    expect(JSON.stringify(data)).not.toContain('omit-me');
    expect(calls).toBe(2);
  });
}
it('has eighteen distinct templates with registered actions and no automatic consent',()=>{
  expect(new Set(WORKFLOW_TEMPLATES.map(t=>t.key)).size).toBe(18);
  for(const template of WORKFLOW_TEMPLATES) for(const step of template.steps) if(step.type==='action'){
    expect(registry.getTool(step.toolName)?.provider).toBe(step.provider);
    expect(step.allowAutomatedWrite).not.toBe(true);
  }
});

for (const id of ['gmail','outlook'] as const) {
  it('uses PKCE and rejects overbroad '+id+' grants',async()=>{
    const adapter=registry.getProvider(id)!;
    const env={ [id.toUpperCase()+'_CLIENT_ID']:'client', [id.toUpperCase()+'_CLIENT_SECRET']:'secret' };
    const redirectUri='https://example.org/callback';
    const scopes=adapter.getOAuthConfigStatus(env).defaultScopes;
    const url=new URL(await adapter.buildAuthorizeUrl!({redirectUri,codeChallenge:'challenge',state:'state',scopes},env));
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe('challenge');
    expect(url.href).not.toContain('secret');
    const exchange=(scope:string)=>adapter.exchangeCode!({redirectUri,codeVerifier:'verifier',code:'code'},async(_,init)=>{
      expect(String(init?.body)).toContain('code_verifier=verifier');
      return Response.json({access_token:'abc',scope,expires_in:3600});
    },env);
    await expect(exchange(scopes.join(' '))).resolves.toMatchObject({scopes});
    await expect(exchange(scopes.join(' ')+' Mail.Send')).rejects.toMatchObject({code:'FORBIDDEN_SCOPE'});
  });
}

for (const [name,host,payload] of [
  ['docs_get_outline','docs.googleapis.com',{documentId:'doc',title:'Test',tabs:[]}],
  ['sheets_get_tabs','sheets.googleapis.com',{spreadsheetId:'doc',properties:{title:'Test'},sheets:[]}],
] as const) {
  it('limits '+name+' to file metadata',async()=>{
    const tool=registry.getTool(name)!;
    expect(tool.requiredScopes).toEqual(['https://www.googleapis.com/auth/drive.file']);
    const data=await tool.execute({fileId:'doc'}, {userId:'test',connectionId:'test',correlationId:'test',env:{},
      credentials:{authMethod:'oauth2',accessToken:'test',scopes:tool.requiredScopes,metadata:{}},
      fetchImpl:async url=>{
        expect(new URL(String(url)).hostname).toBe(host);
        return Response.json({...payload,secret:'omit-me'});
      }});
    expect(data).toEqual(payload);
  });
}
