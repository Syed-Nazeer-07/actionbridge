import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { users, mcpEndpoints, sessions, toolPolicies } from '@actionbridge/db';
import { getAllowedOrigins } from '../../apps/api/src/auth.js';
import { createTestServer } from './helpers.js';

describe('Account provisioning and browser security boundaries', () => {
  it('allows only configured HTTP(S) browser origins in production', () => {
    const origins = getAllowedOrigins({
      NODE_ENV: 'production', APP_BASE_URL: 'https://app.example.test',
      API_BASE_URL: 'https://api.example.test',
      CORS_ORIGIN: ' https://other.example.test/path, garbage, file:///tmp, null ',
    });
    expect(origins).toEqual(['https://app.example.test','https://api.example.test','https://other.example.test']);
    expect(getAllowedOrigins({NODE_ENV:'development'})).toContain('http://localhost:3000');
  });

  it('rejects cross-origin credential forms and protects session responses from caching', async () => {
    const bundle = await createTestServer();
    try {
      const input = {email:'origin-boundary@example.test',name:'Origin Boundary',password:'StrongPassword123!'};
      const post = (path:string, headers:Record<string,string>={}, body:unknown=input) => fetch(bundle.baseUrl+path,{
        method:'POST', headers:{'Content-Type':'application/json',...headers}, body:JSON.stringify(body),
      });
      const forbidden = await post('/api/auth/register',{Origin:'https://untrusted.example'});
      expect(forbidden.status).toBe(403);
      expect(forbidden.headers.get('cache-control')).toBe('private, no-store');
      expect((await forbidden.json()).error.code).toBe('CSRF_INVALID');
      expect((await post('/api/auth/register',{'Sec-Fetch-Site':'cross-site'})).status).toBe(403);
      const allowed = await post('/api/auth/register',{Origin:'http://127.0.0.1:3000'});
      expect(allowed.status).toBe(201);
      expect(allowed.headers.get('cache-control')).toBe('private, no-store');
      expect(allowed.headers.get('referrer-policy')).toBe('no-referrer');
      const cookie = allowed.headers.getSetCookie().find(c=>c.startsWith('ab_session='))!.split(';')[0]!;
      expect((await post('/api/auth/login',{Origin:'null'})).status).toBe(403);
      expect((await post('/api/auth/login',{'Sec-Fetch-Site':'cross-site'})).status).toBe(403);
      const invalid = await post('/api/auth/login',{}, {...input,password:'incorrect'});
      const missing = await post('/api/auth/login',{}, {...input,email:'not-a-user@example.test'});
      expect(invalid.status).toBe(401);
      expect(missing.status).toBe(401);
      expect(await invalid.json()).toEqual(await missing.json());
      for (const path of ['/api/auth/me','/api/auth/me?view=identity','/api/auth/sessions','/api/mcp/tokens','/api/workflows','/api/approvals']) {
        const response = await fetch(bundle.baseUrl+path,{headers:{Cookie:cookie}});
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toContain('no-store');
        expect(response.headers.get('referrer-policy')).toBe('no-referrer');
        const data=await response.json();
        if(path.endsWith('?view=identity')) {
          expect(data.user.email).toBe(input.email);
          expect(data.defaultEndpoint).toBeUndefined();
        } else if(path==='/api/auth/me') expect(data.defaultEndpoint?.id).toBeTruthy();
      }
      const anonymous = await fetch(bundle.baseUrl+'/api/auth/me?view=identity');
      expect(anonymous.status).toBe(401);
      expect(anonymous.headers.get('cache-control')).toContain('no-store');
      const duplicate = await fetch(bundle.baseUrl+'/oauth/token',{
        method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'},
        body:'grant_type=authorization_code&grant_type=refresh_token&code=secret-example',
      });
      expect(duplicate.status).toBe(400);
      expect(await duplicate.text()).not.toContain('secret-example');
      expect(duplicate.headers.get('cache-control')).toContain('no-store');
    } finally { await bundle.close(); }
  });

  it('rolls back provisioning failure and resolves concurrent duplicate registration atomically', async () => {
    const bundle = await createTestServer();
    try {
      const email='atomic-registration@example.test';
      const register=()=>fetch(bundle.baseUrl+'/api/auth/register',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({email,name:'Atomic Registration',password:'StrongPassword123!'}),
      });
      // Force a policy-insertion failure inside the isolated test database.
      await bundle.dbHandle.executeRawSql(`
        CREATE FUNCTION ab_test_fail_policy() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'test provisioning failure'; END; $$;
        CREATE TRIGGER ab_test_policy_failure BEFORE INSERT ON tool_policies
        FOR EACH ROW EXECUTE FUNCTION ab_test_fail_policy();
      `);
      const failed = await register();
      expect(failed.status).toBe(500);
      expect(failed.headers.getSetCookie()).toHaveLength(0);
      expect(await bundle.dbHandle.db.select().from(users).where(eq(users.email,email))).toHaveLength(0);
      expect(await bundle.dbHandle.db.select().from(mcpEndpoints)).toHaveLength(0);
      expect(await bundle.dbHandle.db.select().from(sessions)).toHaveLength(0);
      await bundle.dbHandle.executeRawSql('DROP TRIGGER ab_test_policy_failure ON tool_policies; DROP FUNCTION ab_test_fail_policy();');
      const results=await Promise.all([register(),register()]);
      expect(results.map(r=>r.status).sort()).toEqual([201,409]);
      const [owner]=await bundle.dbHandle.db.select().from(users).where(eq(users.email,email));
      expect(owner).toBeTruthy();
      expect(await bundle.dbHandle.db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId,owner!.id))).toHaveLength(1);
      expect(await bundle.dbHandle.db.select().from(sessions).where(eq(sessions.userId,owner!.id))).toHaveLength(1);
      expect(await bundle.dbHandle.db.select().from(toolPolicies).where(eq(toolPolicies.userId,owner!.id))).toHaveLength(211);
    } finally { await bundle.close(); }
  });
});
