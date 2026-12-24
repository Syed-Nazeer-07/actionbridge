import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { buildConnectionAad, providerConnections } from '@actionbridge/db';
import {
  GITHUB_SCOPE_PUBLIC_REPO,
  GITHUB_SCOPE_READ_USER,
  GITHUB_SCOPE_REPO,
} from '@actionbridge/providers';
import {
  computeCodeChallengeS256,
  encryptSecret,
  generateCodeVerifier,
  parseKeyringFromEnv,
} from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

describe('MCP Protocol v2 (Streamable HTTP), OAuth 2.1 Discovery, Tool Filtering & Server-Enforced Approvals', () => {
  it('completes the full MCP OAuth 2.1 + Streamable HTTP lifecycle from discovery through revocation', async () => {
    let createdIssueCount = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === 'https://api.github.com/repos/modelcontextprotocol/typescript-sdk') {
        return new Response(
          JSON.stringify({
            id: 999,
            full_name: 'modelcontextprotocol/typescript-sdk',
            private: false,
            description: 'Official MCP TypeScript SDK',
            default_branch: 'main',
            language: 'TypeScript',
            stargazers_count: 15000,
            forks_count: 1200,
            open_issues_count: 25,
            html_url: 'https://github.com/modelcontextprotocol/typescript-sdk',
            topics: ['mcp', 'typescript'],
            updated_at: '2026-11-20T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/repos/acme/demo/issues' && init?.method === 'POST') {
        createdIssueCount += 1;
        const body = JSON.parse(String(init.body ?? '{}')) as { title: string };
        return new Response(
          JSON.stringify({
            id: 500 + createdIssueCount,
            number: 10 + createdIssueCount,
            title: body.title,
            state: 'open',
            html_url: `https://github.com/acme/demo/issues/${10 + createdIssueCount}`,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(`Unhandled upstream URL: ${url}`, { status: 404 });
    };

    const bundle = await createTestServer({ fetchImpl: mockFetch });
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'mcp@actionbridge.dev',
        name: 'MCP Owner',
        password: 'StrongPassword123!',
      });
      const keyring = parseKeyringFromEnv(bundle.server.ctx.env);

      // Connect GitHub for user with repo write scope
      const encGh = encryptSecret(
        'ghp_mcp_owner_token_123',
        buildConnectionAad(user.userId, 'github'),
        keyring
      );
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: user.userId,
        provider: 'github',
        authMethod: 'oauth2',
        status: 'connected',
        externalAccountId: 'gh_1',
        externalAccountName: 'mcp-owner',
        scopes: [GITHUB_SCOPE_READ_USER, GITHUB_SCOPE_PUBLIC_REPO, GITHUB_SCOPE_REPO],
        encryptedAccessToken: encGh.ciphertext,
        encryptionKeyVersion: encGh.keyVersion,
      });

      // Enable github_create_issue on user's MCP endpoint (write tools start disabled by default)
      const enableWritePolicyRes = await fetch(
        `${bundle.baseUrl}/api/mcp/tools/github_create_issue`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Cookie: user.cookie,
            'X-CSRF-Token': user.csrfToken,
          },
          body: JSON.stringify({ enabled: true, requireApproval: true }),
        }
      );
      expect(enableWritePolicyRes.status).toBe(200);

      // 1. Unauthenticated /mcp MUST return 401 with RFC 9728 WWW-Authenticate resource_metadata
      const unauthRes = await fetch(`${bundle.baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      });
      expect(unauthRes.status).toBe(401);
      const wwwAuth = unauthRes.headers.get('www-authenticate') ?? '';
      expect(wwwAuth).toContain('resource_metadata=');
      expect(wwwAuth).toContain('/.well-known/oauth-protected-resource/mcp');

      // 2. RFC 9728 + RFC 8414 Metadata Discovery + RFC 7591 Registration + PKCE S256 OAuth 2.1 Flow
      const prmRes = await fetch(`${bundle.baseUrl}/.well-known/oauth-protected-resource/mcp`);
      expect(prmRes.status).toBe(200);
      const prm = (await prmRes.json()) as {
        resource: string;
        authorization_servers: string[];
      };
      expect(prm.resource).toBe(`${bundle.baseUrl}/mcp`);

      const asmRes = await fetch(
        `${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`
      );
      expect(asmRes.status).toBe(200);
      const asm = (await asmRes.json()) as {
        registration_endpoint: string;
        authorization_endpoint: string;
        token_endpoint: string;
        revocation_endpoint: string;
      };

      const regRes = await fetch(asm.registration_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Vitest MCP Client',
          redirect_uris: ['http://127.0.0.1:49999/callback'],
          scope: 'mcp:tools',
        }),
      });
      expect(regRes.status).toBe(201);
      const clientReg = (await regRes.json()) as { client_id: string };

      const codeVerifier = generateCodeVerifier();
      const codeChallenge = computeCodeChallengeS256(codeVerifier);

      const authInitRes = await fetch(
        `${asm.authorization_endpoint}?client_id=${encodeURIComponent(clientReg.client_id)}&redirect_uri=${encodeURIComponent('http://127.0.0.1:49999/callback')}&response_type=code&code_challenge=${encodeURIComponent(codeChallenge)}&code_challenge_method=S256&resource=${encodeURIComponent(prm.resource)}&scope=mcp:tools&state=xyz123`,
        { redirect: 'manual' }
      );
      expect(authInitRes.status).toBe(302);
      expect(authInitRes.headers.get('location')).toContain('/oauth/consent');

      const consentRequest = {
        client_id: clientReg.client_id,
        redirect_uri: 'http://127.0.0.1:49999/callback',
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        resource: prm.resource,
        scope: 'mcp:tools',
        state: 'xyz123',
      };
      const consentHeaders = {
        'Content-Type': 'application/json',
        Cookie: user.cookie,
        'X-CSRF-Token': user.csrfToken,
      };
      const consentInfoRes = await fetch(`${bundle.baseUrl}/api/mcp/oauth/consent-info`, {
        method: 'POST',
        headers: consentHeaders,
        body: JSON.stringify(consentRequest),
      });
      expect(consentInfoRes.status).toBe(200);
      const { consentProof } = (await consentInfoRes.json()) as { consentProof: string };
      const approveOAuthRes = await fetch(`${bundle.baseUrl}/api/mcp/oauth/approve`, {
        method: 'POST',
        headers: consentHeaders,
        body: JSON.stringify({ ...consentRequest, consentProof }),
      });
      expect(approveOAuthRes.status).toBe(200);
      const { code } = (await approveOAuthRes.json()) as { code: string };

      // Wrong audience (RFC 8707) must fail
      const badResourceRes = await fetch(asm.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: clientReg.client_id,
          redirect_uri: 'http://127.0.0.1:49999/callback',
          code_verifier: codeVerifier,
          resource: 'https://wrong-resource.example/mcp',
        }),
      });
      expect(badResourceRes.status).toBe(400);

      // Valid token exchange
      const tokenRes = await fetch(asm.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: clientReg.client_id,
          redirect_uri: 'http://127.0.0.1:49999/callback',
          code_verifier: codeVerifier,
          resource: prm.resource,
        }),
      });
      expect(tokenRes.status).toBe(200);
      const tokenJson = (await tokenRes.json()) as { access_token: string };
      expect(tokenJson.access_token.startsWith('ab_mcp_')).toBe(true);

      // 3. Connect Official @modelcontextprotocol/client v2 via Streamable HTTP
      const client = new Client(
        { name: 'actionbridge-vitest-client', version: '1.0.0' },
        { capabilities: {} }
      );
      const transport = new StreamableHTTPClientTransport(new URL(`${bundle.baseUrl}/mcp`), {
        authProvider: {
          token: async () => tokenJson.access_token,
        },
      });

      await client.connect(transport);

      const list1 = await client.listTools();
      const toolNames1 = list1.tools.map((t) => t.name);
      expect(toolNames1).toContain('github_get_repository');
      expect(toolNames1).toContain('github_list_repositories');
      expect(toolNames1).toContain('github_create_issue');
      // Disconnected providers must NOT appear
      expect(toolNames1).not.toContain('youtube_search_videos');
      expect(toolNames1).not.toContain('slack_list_conversations');

      // 4. Disable github_list_repositories -> verify removed from tools/list
      await fetch(`${bundle.baseUrl}/api/mcp/tools/github_list_repositories`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: user.cookie,
          'X-CSRF-Token': user.csrfToken,
        },
        body: JSON.stringify({ enabled: false }),
      });

      const list2 = await client.listTools({ cacheMode: 'bypass' });
      expect(list2.tools.map((t) => t.name)).not.toContain('github_list_repositories');

      // 5. Execute real read tool through MCP client
      const readCall = await client.callTool({
        name: 'github_get_repository',
        arguments: { owner: 'modelcontextprotocol', repo: 'typescript-sdk' },
      });
      expect(readCall.isError).toBeFalsy();
      const readText = (readCall.content[0] as { text: string }).text;
      const readData = JSON.parse(readText) as { fullName: string; stars: number };
      expect(readData.fullName).toBe('modelcontextprotocol/typescript-sdk');
      expect(readData.stars).toBe(15000);
      const overview = await fetch(bundle.baseUrl + '/api/workspace/overview', {headers:{ Cookie:user.cookie }});
      expect(await overview.json()).toMatchObject({
        firstReadSeconds: expect.any(Number), usage: {successes:1, activeDays:1},
      });

      // 6. Write tool without approval MUST block and issue pending approvalId
      const blockedWrite = await client.callTool({
        name: 'github_create_issue',
        arguments: {
          owner: 'acme',
          repo: 'demo',
          title: 'Bug report from MCP',
          body: 'Detailed description',
        },
      });
      expect(blockedWrite.isError).toBe(true);
      expect(createdIssueCount).toBe(0);
      const blockedPayload = JSON.parse((blockedWrite.content[0] as { text: string }).text) as {
        error: { code: string; metadata: { approvalId: string } };
      };
      expect(blockedPayload.error.code).toBe('APPROVAL_REQUIRED');
      const approvalId = blockedPayload.error.metadata.approvalId;

      // Approve the pending action via Dashboard API
      const approveActionRes = await fetch(
        `${bundle.baseUrl}/api/approvals/${approvalId}/approve`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: user.cookie,
            'X-CSRF-Token': user.csrfToken,
          },
          body: JSON.stringify({}),
        }
      );
      expect(approveActionRes.status).toBe(200);

      // A different credential belonging to the same owner cannot reuse this approval.
      const secondAgentRes = await fetch(`${bundle.baseUrl}/api/mcp/tokens`, {
        method:'POST',headers:consentHeaders,body:JSON.stringify({name:'Another agent',scopes:['mcp:tools'],allowedProviders:['github']}),
      });
      expect(secondAgentRes.status).toBe(201);
      const secondAgent = await secondAgentRes.json() as {token:{id:string}};
      await expect(bundle.server.ctx.toolEngine.executeTool({
        userId:user.userId,endpointId:user.endpointId,source:'mcp',mcpTokenId:secondAgent.token.id,
        toolName:'github_create_issue',rawArguments:{owner:'acme',repo:'demo',title:'Bug report from MCP',body:'Detailed description',_approvalId:approvalId},
      })).rejects.toMatchObject({code:'APPROVAL_INVALID'});
      expect(createdIssueCount).toBe(0);

      // Tampering arguments with valid approvalId MUST fail!
      const tamperedCall = await client.callTool({
        name: 'github_create_issue',
        arguments: {
          owner: 'acme',
          repo: 'demo',
          title: 'TAMPERED TITLE',
          body: 'Detailed description',
          _approvalId: approvalId,
        },
      });
      expect(tamperedCall.isError).toBe(true);
      expect(createdIssueCount).toBe(0);
      const tamperedJson = JSON.parse((tamperedCall.content[0] as { text: string }).text) as {
        error: { code: string };
      };
      expect(tamperedJson.error.code).toBe('APPROVAL_INVALID');

      // Exact matching arguments + approved _approvalId executes ONCE
      const approvedCall = await client.callTool({
        name: 'github_create_issue',
        arguments: {
          owner: 'acme',
          repo: 'demo',
          title: 'Bug report from MCP',
          body: 'Detailed description',
          _approvalId: approvalId,
        },
      });
      expect(approvedCall.isError).toBeFalsy();
      expect(createdIssueCount).toBe(1);

      // Replaying same _approvalId MUST be rejected
      const replayCall = await client.callTool({
        name: 'github_create_issue',
        arguments: {
          owner: 'acme',
          repo: 'demo',
          title: 'Bug report from MCP',
          body: 'Detailed description',
          _approvalId: approvalId,
        },
      });
      expect(replayCall.isError).toBe(true);
      expect(createdIssueCount).toBe(1);

      // 7. Activity log recorded MCP executions
      const actRes = await fetch(`${bundle.baseUrl}/api/activity?source=mcp`, {
        headers: { Cookie: user.cookie },
      });
      const actJson = (await actRes.json()) as {
        logs: Array<{ toolName: string; status: string }>;
      };
      expect(actJson.logs.some((l) => l.toolName === 'github_get_repository' && l.status === 'success')).toBe(true);
      expect(actJson.logs.some((l) => l.toolName === 'github_create_issue' && l.status === 'success')).toBe(true);

      // 8. Revoking MCP token blocks subsequent calls immediately
      const revokeRes = await fetch(asm.revocation_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: tokenJson.access_token }),
      });
      expect(revokeRes.status).toBe(200);

      await expect(client.listTools({ cacheMode: 'bypass' })).rejects.toThrow();

      await client.close();
    } finally {
      await bundle.close();
    }
  });
});
