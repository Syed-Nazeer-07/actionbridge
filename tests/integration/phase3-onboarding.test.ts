import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { buildConnectionAad, executionLogs, providerConnections } from '@actionbridge/db';
import {
  GITHUB_SCOPE_PUBLIC_REPO,
  GITHUB_SCOPE_READ_USER,
} from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

const PASSWORD = 'StrongPassword123!';

describe('Phase 3 Onboarding & AI Client Connectivity', () => {
  it('distinguishes issued tokens from connected clients, tracks expiring tokens with tenant isolation, runs harmless read tests, and surfaces sanitized diagnostics', async () => {
    const bundle = await createTestServer({
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.startsWith('https://api.github.com/user/repos')) {
          return Response.json([
            {
              id: 101,
              full_name: 'alice/actionbridge-demo',
              private: false,
              description: 'Demo repository',
              default_branch: 'main',
              stargazers_count: 12,
              open_issues_count: 1,
              html_url: 'https://github.com/alice/actionbridge-demo',
              updated_at: '2026-12-01T00:00:00Z',
            },
          ]);
        }
        return new Response(`Unhandled upstream URL: ${url}`, { status: 404 });
      },
    });

    try {
      const alice = await registerTestUser(bundle.baseUrl, {
        email: `onboard-alice-${randomUUID()}@actionbridge.dev`,
        name: 'Alice Onboarding',
        password: PASSWORD,
      });
      const bob = await registerTestUser(bundle.baseUrl, {
        email: `onboard-bob-${randomUUID()}@actionbridge.dev`,
        name: 'Bob Isolated',
        password: PASSWORD,
      });

      const aliceHeaders = {
        'Content-Type': 'application/json',
        Cookie: alice.cookie,
        'X-CSRF-Token': alice.csrfToken,
      };
      const bobHeaders = {
        'Content-Type': 'application/json',
        Cookie: bob.cookie,
        'X-CSRF-Token': bob.csrfToken,
      };

      // Connect GitHub for Alice and enable github_list_repositories.
      const keyring = parseKeyringFromEnv(bundle.server.ctx.env);
      const encGh = encryptSecret(
        'ghp_alice_secret_token_999',
        buildConnectionAad(alice.userId, 'github'),
        keyring
      );
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: alice.userId,
        provider: 'github',
        authMethod: 'token',
        status: 'connected',
        externalAccountId: 'gh_alice',
        externalAccountName: 'alice',
        scopes: [GITHUB_SCOPE_READ_USER, GITHUB_SCOPE_PUBLIC_REPO],
        encryptedAccessToken: encGh.ciphertext,
        encryptionKeyVersion: encGh.keyVersion,
      });

      expect(
        (
          await fetch(`${bundle.baseUrl}/api/mcp/tools/github_list_repositories`, {
            method: 'PATCH',
            headers: aliceHeaders,
            body: JSON.stringify({ enabled: true, requireApproval: false }),
          })
        ).status
      ).toBe(200);

      // 1. Mint a 7-day token and a 1-day (expiring soon) token without using either on /mcp yet.
      const mainTokRes = await fetch(`${bundle.baseUrl}/api/mcp/tokens`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          name: 'Cursor Laptop',
          scopes: ['mcp:read'],
          allowedProviders: ['github'],
          expiresInDays: 7,
        }),
      });
      expect(mainTokRes.status).toBe(201);
      const mainTok = (await mainTokRes.json()) as { plainToken: string; token: { id: string } };

      const shortTokRes = await fetch(`${bundle.baseUrl}/api/mcp/tokens`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          name: 'Temp Check',
          scopes: ['mcp:read'],
          allowedProviders: ['github'],
          expiresInDays: 1,
        }),
      });
      expect(shortTokRes.status).toBe(201);

      // Active tokens != connected clients! Both connectedClients and connectedClientsCount MUST be 0.
      const preOverview = (await (
        await fetch(`${bundle.baseUrl}/api/workspace/overview`, { headers: { Cookie: alice.cookie } })
      ).json()) as {
        activeTokens: number;
        connectedClients: number;
        expiringTokensCount: number;
        clients: Array<{ name: string; connected: boolean; expiringSoon: boolean }>;
      };
      expect(preOverview.activeTokens).toBe(2);
      expect(preOverview.connectedClients).toBe(0);
      expect(preOverview.expiringTokensCount).toBe(1);
      expect(preOverview.clients.every((c) => c.connected === false)).toBe(true);

      const preOnboarding = (await (
        await fetch(`${bundle.baseUrl}/api/mcp/onboarding`, { headers: { Cookie: alice.cookie } })
      ).json()) as {
        activeTokensCount: number;
        connectedClientsCount: number;
        expiringTokens: Array<{ name: string }>;
        recommendedReadTools: Array<{ name: string }>;
        latestClientActivity: unknown;
      };
      expect(preOnboarding.activeTokensCount).toBe(2);
      expect(preOnboarding.connectedClientsCount).toBe(0);
      expect(preOnboarding.latestClientActivity).toBeNull();
      expect(preOnboarding.expiringTokens.map((t) => t.name)).toEqual(['Temp Check']);
      expect(preOnboarding.recommendedReadTools.some((t) => t.name === 'github_list_repositories')).toBe(true);

      // Expiration alerts stay strictly tenant-isolated.
      const aliceAlerts = (await (
        await fetch(`${bundle.baseUrl}/api/workspace/alerts`, { headers: { Cookie: alice.cookie } })
      ).json()) as { expiringTokens: Array<{ name: string }>; totalAttentionCount: number };
      expect(aliceAlerts.expiringTokens).toHaveLength(1);
      expect(aliceAlerts.totalAttentionCount).toBeGreaterThanOrEqual(1);

      const aliceStatus = (await (
        await fetch(`${bundle.baseUrl}/api/workspace/status`, { headers: { Cookie: alice.cookie } })
      ).json()) as { attention: { expiringTokens: number } };
      expect(aliceStatus.attention.expiringTokens).toBe(1);

      const bobStatus = (await (
        await fetch(`${bundle.baseUrl}/api/workspace/status`, { headers: { Cookie: bob.cookie } })
      ).json()) as { attention: { expiringTokens: number } };
      const bobAlerts = (await (
        await fetch(`${bundle.baseUrl}/api/workspace/alerts`, { headers: { Cookie: bob.cookie } })
      ).json()) as { expiringTokens: unknown[] };
      expect(bobStatus.attention.expiringTokens).toBe(0);
      expect(bobAlerts.expiringTokens).toHaveLength(0);

      // Diagnostics before real MCP client auth reports client_connected = warn and token_expiry = warn.
      const preDiag = (await (
        await fetch(`${bundle.baseUrl}/api/mcp/endpoints/${alice.endpointId}/diagnostics`, {
          headers: { Cookie: alice.cookie },
        })
      ).json()) as {
        diagnostics: {
          connectedClientsCount: number;
          checks: Array<{ id: string; status: string }>;
        };
      };
      expect(preDiag.diagnostics.connectedClientsCount).toBe(0);
      expect(preDiag.diagnostics.checks.find((c) => c.id === 'client_connected')?.status).toBe('warn');
      expect(preDiag.diagnostics.checks.find((c) => c.id === 'token_expiry')?.status).toBe('warn');

      // 2. Harmless test read runs safely, returns preview, refuses writes, and NEVER fakes client connection!
      const badWriteTest = await fetch(`${bundle.baseUrl}/api/mcp/endpoints/${alice.endpointId}/test-read`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({ toolName: 'github_create_issue', arguments: {} }),
      });
      expect(badWriteTest.status).toBe(400);

      const crossTenantTest = await fetch(`${bundle.baseUrl}/api/mcp/endpoints/${alice.endpointId}/test-read`, {
        method: 'POST',
        headers: bobHeaders,
        body: JSON.stringify({ toolName: 'github_list_repositories', arguments: {} }),
      });
      expect(crossTenantTest.status).toBe(404);

      const readTest = await fetch(`${bundle.baseUrl}/api/mcp/endpoints/${alice.endpointId}/test-read`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({ toolName: 'github_list_repositories', arguments: {} }),
      });
      expect(readTest.status).toBe(200);
      const readBody = (await readTest.json()) as {
        ok: boolean;
        toolName: string;
        preview: { repositories: Array<{ fullName: string }> };
      };
      expect(readBody.ok).toBe(true);
      expect(readBody.preview.repositories[0]?.fullName).toBe('alice/actionbridge-demo');

      const stillUnconnected = (await (
        await fetch(`${bundle.baseUrl}/api/mcp/onboarding`, { headers: { Cookie: alice.cookie } })
      ).json()) as {
        connectedClientsCount: number;
        latestWorkspaceRead: { toolName: string } | null;
      };
      expect(stillUnconnected.connectedClientsCount).toBe(0);
      expect(stillUnconnected.latestWorkspaceRead?.toolName).toBe('github_list_repositories');

      // 3. Connect an actual MCP client over Streamable HTTP with mainTok -> real authenticated activity detected!
      const client = new Client({ name: 'phase3-vitest-client', version: '1.0.0' }, { capabilities: {} });
      const transport = new StreamableHTTPClientTransport(new URL(`${bundle.baseUrl}/mcp`), {
        authProvider: {
          token: async () => mainTok.plainToken,
        },
      });
      await client.connect(transport);
      const result = await client.callTool({ name: 'github_list_repositories', arguments: {} });
      expect(result.isError).toBeFalsy();
      await client.close();

      // Insert a sanitized failure log to verify diagnostics surfaces recent MCP errors cleanly without secrets.
      await bundle.dbHandle.db.insert(executionLogs).values({
        userId: alice.userId,
        source: 'mcp',
        endpointId: alice.endpointId,
        mcpTokenId: mainTok.token.id,
        provider: 'github',
        toolName: 'github_create_issue',
        actionType: 'write',
        status: 'denied',
        durationMs: 12,
        errorCode: 'TOOL_DISABLED',
        safeErrorMessage: 'Tool github_create_issue is disabled.',
        correlationId: randomUUID(),
      });

      const postOnboarding = (await (
        await fetch(`${bundle.baseUrl}/api/mcp/onboarding`, { headers: { Cookie: alice.cookie } })
      ).json()) as {
        connectedClientsCount: number;
        latestClientActivity: { tokenId: string; tokenName: string; lastUsedAt: string } | null;
        latestMcpRead: { toolName: string } | null;
      };
      expect(postOnboarding.connectedClientsCount).toBe(1);
      expect(postOnboarding.latestClientActivity).toMatchObject({
        tokenId: mainTok.token.id,
        tokenName: 'Cursor Laptop',
      });
      expect(postOnboarding.latestMcpRead?.toolName).toBe('github_list_repositories');

      const postOverview = (await (
        await fetch(`${bundle.baseUrl}/api/workspace/overview`, { headers: { Cookie: alice.cookie } })
      ).json()) as {
        connectedClients: number;
        clients: Array<{ name: string; connected: boolean }>;
      };
      expect(postOverview.connectedClients).toBe(1);
      expect(postOverview.clients.find((c) => c.name === 'Cursor Laptop')?.connected).toBe(true);

      const postDiag = (await (
        await fetch(`${bundle.baseUrl}/api/mcp/endpoints/${alice.endpointId}/diagnostics`, {
          headers: { Cookie: alice.cookie },
        })
      ).json()) as {
        diagnostics: {
          connectedClientsCount: number;
          lastClientActivityAt: string | null;
          recentMcpErrors: Array<{ toolName: string; errorCode: string | null }>;
          checks: Array<{ id: string; status: string }>;
        };
      };
      expect(postDiag.diagnostics.connectedClientsCount).toBe(1);
      expect(postDiag.diagnostics.lastClientActivityAt).not.toBeNull();
      expect(postDiag.diagnostics.checks.find((c) => c.id === 'client_connected')?.status).toBe('pass');
      expect(postDiag.diagnostics.checks.find((c) => c.id === 'test_call_verified')?.status).toBe('pass');
      expect(postDiag.diagnostics.recentMcpErrors[0]).toMatchObject({
        toolName: 'github_create_issue',
        errorCode: 'TOOL_DISABLED',
      });
      expect(JSON.stringify(postDiag)).not.toContain('ghp_alice_secret_token_999');
    } finally {
      await bundle.close();
    }
  });
});
