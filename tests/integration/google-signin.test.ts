import { generateKeyPairSync, sign } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { googleSigninStates, mcpEndpoints, sessions, toolPolicies, users } from '@actionbridge/db';
import { createTestServer, registerTestUser } from './helpers.js';

describe('Google account authentication', () => {
  it('validates signed identity, browser-bound single-use state and account isolation', async () => {
    const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
    const jwk={...publicKey.export({format:'jwk'}),kid:'test-key',alg:'RS256',use:'sig'};
    const origin='http://127.0.0.1:3000';
    const clientId='google-signin-test-client';
    let nonce='';
    let email='google-user@example.com';
    let subject='google-stable-subject';
    let audience=clientId;
    let tokenNonce:string|undefined;
    let verified=true;
    let exchanges=0;
    const mockFetch:typeof fetch=async(input,init)=>{
      const url=String(input);
      if(url==='https://oauth2.googleapis.com/token'){
        exchanges++;
        const body=new URLSearchParams(String(init?.body??''));
        expect(body.get('grant_type')).toBe('authorization_code');
        expect(body.get('client_id')).toBe(clientId);
        expect(body.get('code_verifier')?.length).toBeGreaterThan(43);
        expect(body.get('redirect_uri')).toBe(origin+'/api/auth/google/callback');
        const now=Math.floor(Date.now()/1000);
        const header=Buffer.from(JSON.stringify({alg:'RS256',kid:'test-key'})).toString('base64url');
        const claims=Buffer.from(JSON.stringify({iss:'https://accounts.google.com',aud:audience,sub:subject,nonce:tokenNonce??nonce,email,email_verified:verified,name:'Google Test',iat:now,exp:now+3600})).toString('base64url');
        const signature=sign('RSA-SHA256',Buffer.from(header+'.'+claims),privateKey).toString('base64url');
        return Response.json({id_token:header+'.'+claims+'.'+signature});
      }
      if(url==='https://www.googleapis.com/oauth2/v3/certs')return Response.json({keys:[jwk]});
      return new Response('Not found',{status:404});
    };
    const bundle=await createTestServer({fetchImpl:mockFetch,envOverrides:{
      GOOGLE_SIGNIN_CLIENT_ID:clientId,GOOGLE_SIGNIN_CLIENT_SECRET:'test-only-secret',
      GOOGLE_SIGNIN_REDIRECT_URI:origin+'/api/auth/google/callback',
    }});
    try {
      const status=await fetch(bundle.baseUrl+'/api/auth/google/status');
      expect(await status.json()).toEqual({enabled:true,origin});
      const badOrigin=await fetch(bundle.baseUrl+'/api/auth/google/start',{method:'POST',headers:{Origin:'https://evil.example','Content-Type':'application/json'},body:'{}'});
      expect(badOrigin.status).toBe(403);
      async function begin(next='/workflows') {
        const response=await fetch(bundle.baseUrl+'/api/auth/google/start',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({mode:'signup',next})});
        expect(response.status).toBe(200);
        const {authorizeUrl}=await response.json() as {authorizeUrl:string};
        const url=new URL(authorizeUrl);
        expect(url.origin).toBe('https://accounts.google.com');
        expect(url.searchParams.get('scope')).toBe('openid email profile');
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        nonce=url.searchParams.get('nonce')!;
        const cookie=response.headers.getSetCookie().find(s=>s.startsWith('ab_google_flow='))!.split(';')[0]!;
        return {cookie,state:url.searchParams.get('state')!};
      }
      async function callback(flow:{cookie:string,state:string},cookie=flow.cookie) {
        return fetch(bundle.baseUrl+'/api/auth/google/callback?'+new URLSearchParams({state:flow.state,code:'test-code'}),{headers:{Cookie:cookie},redirect:'manual'});
      }
      const flow=await begin();
      const foreign=await callback(flow,'ab_google_flow=wrong-browser');
      expect(foreign.headers.get('location')).toContain('google_error=expired');
      expect(exchanges).toBe(0);
      const result=await callback(flow);
      expect(result.headers.get('location')).toBe(origin+'/workflows');
      const sessionCookie=result.headers.getSetCookie().find(s=>s.startsWith('ab_session='))!.split(';')[0]!;
      const [created]=await bundle.dbHandle.db.select().from(users).where(eq(users.googleSubject,subject));
      expect(created?.email).toBe(email);
      expect(created?.passwordHash).toBe('google-only');
      const endpoints=await bundle.dbHandle.db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId,created!.id));
      expect(endpoints).toHaveLength(1);
      expect((await bundle.dbHandle.db.select().from(toolPolicies).where(eq(toolPolicies.userId,created!.id))).length).toBeGreaterThan(0);
      const me=await fetch(bundle.baseUrl+'/api/auth/me',{headers:{Cookie:sessionCookie}});
      expect((await me.json() as {user:{id:string,signInMethod:string}}).user).toMatchObject({id:created!.id,signInMethod:'google'});
      expect((await callback(flow)).headers.get('location')).toContain('google_error=expired');
      expect(exchanges).toBe(1);
      const again=await callback(await begin('//evil.example'));
      expect(again.headers.get('location')).toBe(origin+'/overview');
      expect(await bundle.dbHandle.db.select().from(users).where(eq(users.googleSubject,subject))).toHaveLength(1);
      expect(await bundle.dbHandle.db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId,created!.id))).toHaveLength(1);
      // A used-up hourly quota stops new accounts, not sign-ins to existing ones.
      for(let taken=0;taken<100;taken++) { try { bundle.server.ctx.signups.take('all'); } catch { break; } }
      expect((await callback(await begin())).headers.get('location')).toBe(origin+'/workflows');
      const known={email,subject};
      email='newcomer@example.com';subject='newcomer-subject';
      expect((await callback(await begin())).headers.get('location')).toContain('google_error=busy');
      expect(await bundle.dbHandle.db.select().from(users).where(eq(users.googleSubject,subject))).toHaveLength(0);
      bundle.server.ctx.signups.clear('all');
      ({email,subject}=known);
      // The verified Google subject, not an email match, identifies an account.
      await registerTestUser(bundle.baseUrl,{email:'password@example.com',name:'Existing',password:'Password123!'});
      email='password@example.com';subject='different-subject';
      expect((await callback(await begin())).headers.get('location')).toContain('google_error=account_exists');
      email='another@example.com';audience='wrong-audience';
      expect((await callback(await begin())).headers.get('location')).toContain('google_error=failed');
      audience=clientId;tokenNonce='wrong-nonce';
      expect((await callback(await begin())).headers.get('location')).toContain('google_error=failed');
      tokenNonce=undefined;verified=false;
      expect((await callback(await begin())).headers.get('location')).toContain('google_error=failed');
      expect(await bundle.dbHandle.db.select().from(users).where(eq(users.googleSubject,subject))).toHaveLength(0);
      expect(await bundle.dbHandle.db.select().from(googleSigninStates)).toHaveLength(0);
      // Password login cannot access a Google-only account.
      const passwordLogin=await fetch(bundle.baseUrl+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:created!.email,password:'google-only'})});
      expect(passwordLogin.status).toBe(401);
      const [session]=await bundle.dbHandle.db.select().from(sessions).where(eq(sessions.userId,created!.id)).limit(1);
      expect(session).toBeDefined();
    } finally {await bundle.close();}
  });
});
