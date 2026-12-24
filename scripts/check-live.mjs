// Anonymous release checks. No registrations, stored credentials or provider actions.
import assert from 'node:assert/strict';
import { createDefaultProviderRegistry } from '@actionbridge/providers';

const registry = createDefaultProviderRegistry();
const web = 'https://actionbridge-sigma.vercel.app';
const api = 'https://actionbridge-api-i8u3.onrender.com';
const expected = process.argv[2];
if (expected && !/^[a-f0-9]{12,40}$/.test(expected)) throw Error('Expected a commit SHA');

async function check(origin, path, validate, init = {}) {
  try {
    const response = await fetch(origin + path, {
      ...init, redirect: 'error', signal: AbortSignal.timeout(60000),
    });
    try {
      await validate(response);
      console.log('PASS', origin, path, response.status);
    } finally {
      if (!response.bodyUsed) await response.body?.cancel();
    }
  } catch (error) {
    process.exitCode = 1;
    console.error('FAIL', origin, path, error.name, error.code ?? '');
  }
}

await Promise.all([api, web].flatMap(origin => [
  check(origin, '/health', async r => {
    assert.equal(r.status, 200);
    const data = await r.json();
    console.log(origin, data.providersCount, 'providers', data.toolsCount, 'tools', data.revision ?? 'unknown revision');
    assert.equal(data.providersCount, registry.listProviders().length);
    assert.equal(data.toolsCount, registry.listTools().length);
    if (expected) assert.equal(data.revision, expected.slice(0, 12));
  }),
  check(origin, '/ready', async r => assert.equal((await r.json()).ready, true)),
  check(origin, '/ready/automation', async r => {
    assert.equal(r.status, 200);
    assert.equal((await r.json()).automation, 'healthy');
  }),
  check(origin, '/.well-known/oauth-protected-resource/mcp', async r => {
    const resource = await r.json();
    assert.equal(resource.resource, api + '/mcp');
    assert.ok(resource.authorization_servers.includes(api));
  }),
  check(origin, '/.well-known/oauth-authorization-server', async r => {
    const metadata = await r.json();
    assert.equal(metadata.issuer, api);
    assert.ok(metadata.code_challenge_methods_supported.includes('S256'));
    assert.equal(metadata.token_endpoint, api + '/oauth/token');
  }),
  check(origin, '/mcp', r => {
    assert.equal(r.status, 401);
    assert.match(r.headers.get('www-authenticate') ?? '', /Bearer .*resource_metadata=/);
  }, {
    method: 'POST',
    headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
    body: JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{
      protocolVersion:'2025-06-18', capabilities:{},clientInfo:{name:'ActionBridge release check',version:'1.0.0'},
    }}),
  }),
]));
