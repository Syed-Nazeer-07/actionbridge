import { describe, expect, it } from 'vitest';
import { computeCodeChallengeS256, generateCodeVerifier } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

describe('MCP OAuth consent and client validation', () => {
  it('rejects unregistered or mismatched clients, redirects, scopes and resources before issuing codes', async () => {
    const bundle = await createTestServer();
    try {
      const base = bundle.baseUrl;
      const user = await registerTestUser(base,{email:'consent-owner@example.com',name:'Consent Owner',password:'StrongPassword123!'});
      const other = await registerTestUser(base,{email:'consent-other@example.com',name:'Other Owner',password:'StrongPassword123!'});
      const headers = {'Content-Type':'application/json',Cookie:user.cookie,'X-CSRF-Token':user.csrfToken};
      const register = (body:Record<string,unknown>)=>fetch(base+'/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const redirect = 'http://127.0.0.1:49999/callback';
      for(const body of [
        {redirect_uris:[redirect+'#fragment']},
        {redirect_uris:['https://user:password@example.com/callback']},
        {redirect_uris:[redirect],scope:'unsupported'},
        {redirect_uris:[redirect],grant_types:['client_credentials']},
        {redirect_uris:[redirect],token_endpoint_auth_method:'client_secret_post'},
        {redirect_uris:[42]},
      ]) expect((await register(body)).status).toBe(400);
      const registered = await register({client_name:'Registered test client',redirect_uris:[redirect],scope:'mcp:read'});
      expect(registered.status).toBe(201);
      const {client_id} = await registered.json() as {client_id:string};
      const verifier = generateCodeVerifier();
      const valid = {client_id,redirect_uri:redirect,code_challenge:computeCodeChallengeS256(verifier),code_challenge_method:'S256',resource:base+'/mcp',scope:'mcp:read',state:'test-state'};
      const authorize = (body:Record<string,string>)=>fetch(base+'/oauth/authorize?'+new URLSearchParams({...body,response_type:'code'}),{redirect:'manual'});
      const post = (path:string,body:Record<string,unknown>)=>fetch(base+'/api/mcp/oauth/'+path,{method:'POST',headers,body:JSON.stringify(body)});
      for(const patch of [
        {client_id:'unknown-client'},
        {redirect_uri:'https://example.com/other'},
        {scope:'mcp:tools'},
        {code_challenge:'short'},
        {resource:'https://example.com/mcp'},
        {resource:base+'/mcp?bad=1'},
      ]) {
        const request = {...valid,...patch};
        expect((await authorize(request)).status).toBe(400);
        for(const path of ['consent-info','approve','deny']) expect((await post(path,request)).status).toBe(400);
      }
      const otherEndpoints = await fetch(base+'/api/mcp/endpoints',{headers:{Cookie:other.cookie}});
      const {endpoints}=await otherEndpoints.json() as {endpoints:Array<{slug:string}>};
      expect(endpoints.length).toBeGreaterThan(0);
      expect((await post('approve',{...valid,resource:base+'/mcp/'+endpoints[0]!.slug})).status).toBe(403);
      expect((await post('approve',{...valid,endpointId:other.endpointId})).status).toBe(403);
      expect((await authorize(valid)).status).toBe(302);
      const info=await post('consent-info',{...valid,client_name:'Spoofed name'});
      expect(info.status).toBe(200);
      const detail = await info.json() as {consentProof:string};
      expect(detail).toMatchObject({clientName:'Registered test client',scope:'mcp:read',redirectUri:redirect,resource:base+'/mcp'});
      expect(detail.consentProof).toMatch(/^\d{13}\.[A-Za-z0-9_-]{43}$/);
      const reviewed = {...valid,consentProof:detail.consentProof};
      for (const decision of ['approve','deny']) {
        expect((await post(decision,valid)).status).toBe(409);
        expect((await post(decision,{...reviewed,state:'changed-state'})).status).toBe(409);
        expect((await post(decision,{...reviewed,code_challenge:computeCodeChallengeS256(generateCodeVerifier())})).status).toBe(409);
        expect((await post(decision,{...reviewed,consentProof:'1000000000000.'+detail.consentProof.split('.')[1]})).status).toBe(409);
        const crossSession = await fetch(base+'/api/mcp/oauth/'+decision,{
          method:'POST',headers:{'Content-Type':'application/json',Cookie:other.cookie,'X-CSRF-Token':other.csrfToken},
          body:JSON.stringify(reviewed),
        });
        expect(crossSession.status).toBe(409);
      }
      const denied=await post('deny',reviewed);
      expect(denied.status).toBe(200);
      const deniedUrl=new URL((await denied.json() as {redirectUrl:string}).redirectUrl);
      expect(deniedUrl.searchParams.get('error')).toBe('access_denied');
      expect(deniedUrl.searchParams.has('code')).toBe(false);
      const approved=await post('approve',reviewed);
      expect(approved.status).toBe(200);
      const {code}=await approved.json() as {code:string};
      const exchange=()=>fetch(base+'/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code,client_id,redirect_uri:redirect,code_verifier:verifier,resource:base+'/mcp'})});
      const token=await exchange();
      expect(token.status).toBe(200);
      expect(token.headers.get('cache-control')).toBe('no-store');
      expect(await token.json()).toMatchObject({scope:'mcp:read',resource:base+'/mcp'});
      expect((await exchange()).status).toBe(400);
      const metadata=await fetch(base+'/.well-known/oauth-authorization-server',{headers:{'X-Forwarded-Proto':'https','Host':'untrusted.example'}});
      expect(await metadata.json()).toMatchObject({issuer:base,token_endpoint_auth_methods_supported:['none']});
    } finally { await bundle.close(); }
  });
});
