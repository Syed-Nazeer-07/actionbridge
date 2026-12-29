import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { buildConnectionAad, providerConnections, sessions } from '@actionbridge/db';
import { createDefaultProviderRegistry, TokenManager, type ProviderAdapter } from '@actionbridge/providers';
import { AppError, encryptSecret } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

describe('Phase 11: Security Hardening, Token Revocation & Session Management', () => {
  it('enforces approval-by-default on every write/destructive tool and never leaks credentials across read endpoints', async () => {
    const registry = createDefaultProviderRegistry();
    const providers = registry.listProviders();
    const tools = registry.listTools();
    expect(providers).toHaveLength(29);
    expect(tools).toHaveLength(211);
    for (const tool of tools) {
      if (tool.actionType !== 'read') {
        expect(tool.requiresApprovalByDefault, tool.name).toBe(true);
      }
    }

    const bundle = await createTestServer();
    try {
      const owner = await registerTestUser(bundle.baseUrl, {
        email: 'phase11-sec@actionbridge.dev',
        name: 'Phase11 Security',
        password: 'StrongPassword123!',
      });

      const rawProviderAccess = 'ghp_SUPER_SECRET_ACCESS_TOKEN_11111';
      const rawProviderRefresh = 'ghr_SUPER_SECRET_REFRESH_TOKEN_22222';
      const aad = buildConnectionAad(owner.userId, 'github');
      const encAccess = encryptSecret(rawProviderAccess, aad, bundle.server.ctx.keyring);
      const encRefresh = encryptSecret(rawProviderRefresh, aad, bundle.server.ctx.keyring);

      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: owner.userId,
        provider: 'github',
        authMethod: 'oauth2',
        status: 'connected',
        externalAccountId: 'gh-sec-1',
        externalAccountName: 'sec-owner',
        scopes: ['repo'],
        encryptedAccessToken: encAccess.ciphertext,
        encryptedRefreshToken: encRefresh.ciphertext,
        encryptionKeyVersion: encAccess.keyVersion,
      });

      const mintRes = await fetch(`${bundle.baseUrl}/api/mcp/tokens`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: owner.cookie,
          'X-CSRF-Token': owner.csrfToken,
        },
        body: JSON.stringify({ name: 'Audit Client', scopes: ['mcp:read'] }),
      });
      expect(mintRes.status).toBe(201);
      const { plainToken } = (await mintRes.json()) as { plainToken: string };
      const rawSessionValue = owner.cookie.split('=')[1]!;

      const sensitiveValues = [
        rawProviderAccess,
        rawProviderRefresh,
        encAccess.ciphertext,
        encRefresh.ciphertext,
        plainToken,
        rawSessionValue,
        'tokenHash',
        'passwordHash',
      ];

      for (const path of [
        '/api/integrations',
        '/api/mcp/tokens',
        '/api/workflows/templates',
        '/api/activity',
        '/api/approvals',
        '/api/auth/sessions',
      ]) {
        const res = await fetch(`${bundle.baseUrl}${path}`, {
          headers: { Cookie: owner.cookie },
        });
        expect(res.status, path).toBe(200);
        const body = await res.text();
        for (const secret of sensitiveValues) {
          expect(body, `${path} leaked ${secret}`).not.toContain(secret);
        }
      }
    } finally {
      await bundle.close();
    }
  });

  it('distinguishes expired, revoked, and transient refresh failures while redacting secrets from stored errors', async () => {
    const bundle = await createTestServer();
    try {
      const owner = await registerTestUser(bundle.baseUrl, {
        email: 'phase11-tokmgr@actionbridge.dev',
        name: 'Phase11 Tokens',
        password: 'StrongPassword123!',
      });

      const manager = new TokenManager({ keyring: bundle.server.ctx.keyring });
      const past = new Date(Date.now() - 60_000);

      // 1. Expired without refresh token -> status: 'expired', TOKEN_EXPIRED
      const ghAad = buildConnectionAad(owner.userId, 'github');
      const [expRow] = await bundle.dbHandle.db
        .insert(providerConnections)
        .values({
          userId: owner.userId,
          provider: 'github',
          authMethod: 'oauth2',
          status: 'connected',
          externalAccountId: 'gh-exp',
          externalAccountName: 'exp-account',
          scopes: ['repo'],
          encryptedAccessToken: encryptSecret('expired-tok', ghAad, bundle.server.ctx.keyring).ciphertext,
          encryptedRefreshToken: null,
          tokenExpiresAt: past,
        })
        .returning();

      const expiredAdapter = {
        displayName: 'GitHub',
      } as ProviderAdapter;

      await expect(manager.getValidCredentials(bundle.dbHandle.db, expiredAdapter, expRow!)).rejects.toMatchObject({
        code: 'TOKEN_REFRESH_FAILED',
        statusCode: 401,
      });
      const [expAfter] = await bundle.dbHandle.db
        .select()
        .from(providerConnections)
        .where(eq(providerConnections.id, expRow!.id));
      expect(expAfter?.status).toBe('expired');
      expect(expAfter?.lastErrorCode).toBe('TOKEN_EXPIRED');

      // 2. invalid_grant with embedded secret -> status: 'revoked', TOKEN_REVOKED, secret redacted
      const slackAad = buildConnectionAad(owner.userId, 'slack');
      const [revRow] = await bundle.dbHandle.db
        .insert(providerConnections)
        .values({
          userId: owner.userId,
          provider: 'slack',
          authMethod: 'oauth2',
          status: 'connected',
          externalAccountId: 'sl-rev',
          externalAccountName: 'rev-account',
          scopes: ['channels:read'],
          encryptedAccessToken: encryptSecret('old-slack-access', slackAad, bundle.server.ctx.keyring).ciphertext,
          encryptedRefreshToken: encryptSecret('old-slack-refresh', slackAad, bundle.server.ctx.keyring).ciphertext,
          tokenExpiresAt: past,
        })
        .returning();

      const revokedAdapter = {
        displayName: 'Slack',
        refreshToken: async () => {
          throw new Error('invalid_grant: token revoked for Bearer secret_abc123456789');
        },
      } as unknown as ProviderAdapter;

      await expect(manager.getValidCredentials(bundle.dbHandle.db, revokedAdapter, revRow!)).rejects.toMatchObject({
        code: 'TOKEN_REFRESH_FAILED',
        statusCode: 401,
      });
      const [revAfter] = await bundle.dbHandle.db
        .select()
        .from(providerConnections)
        .where(eq(providerConnections.id, revRow!.id));
      expect(revAfter?.status).toBe('needs_reauth');
      expect(revAfter?.lastErrorCode).toBe('TOKEN_REVOKED');
      expect(revAfter?.lastErrorMessage).not.toContain('secret_abc123456789');

      // 3. Generic 502 refresh failure -> status: 'needs_reauth', TOKEN_REFRESH_FAILED
      const notionAad = buildConnectionAad(owner.userId, 'notion');
      const [errRow] = await bundle.dbHandle.db
        .insert(providerConnections)
        .values({
          userId: owner.userId,
          provider: 'notion',
          authMethod: 'oauth2',
          status: 'connected',
          externalAccountId: 'nt-err',
          externalAccountName: 'err-account',
          scopes: ['read'],
          encryptedAccessToken: encryptSecret('old-notion-access', notionAad, bundle.server.ctx.keyring).ciphertext,
          encryptedRefreshToken: encryptSecret('old-notion-refresh', notionAad, bundle.server.ctx.keyring).ciphertext,
          tokenExpiresAt: past,
        })
        .returning();

      const transientAdapter = {
        displayName: 'Notion',
        refreshToken: async () => {
          throw new AppError({
            code: 'UPSTREAM_ERROR',
            statusCode: 502,
            safeMessage: 'Upstream error with Bearer secret_xyz987654321',
          });
        },
      } as unknown as ProviderAdapter;

      await expect(manager.getValidCredentials(bundle.dbHandle.db, transientAdapter, errRow!)).rejects.toMatchObject({
        code: 'TOKEN_REFRESH_FAILED',
        statusCode: 401,
      });
      const [errAfter] = await bundle.dbHandle.db
        .select()
        .from(providerConnections)
        .where(eq(providerConnections.id, errRow!.id));
      expect(errAfter?.status).toBe('needs_reauth');
      expect(errAfter?.lastErrorCode).toBe('TOKEN_REFRESH_FAILED');
      expect(errAfter?.lastErrorMessage).not.toContain('secret_xyz987654321');
    } finally {
      await bundle.close();
    }
  });

  it('excludes expired sessions and revokes only other owned sessions on DELETE /api/auth/sessions', async () => {
    const bundle = await createTestServer();
    try {
      const email = 'phase11-sessions@actionbridge.dev';
      const password = 'StrongPassword123!';
      const owner = await registerTestUser(bundle.baseUrl, {
        email,
        name: 'Phase11 Sessions',
        password,
      });
      const outsider = await registerTestUser(bundle.baseUrl, {
        email: 'phase11-outsider@actionbridge.dev',
        name: 'Phase11 Outsider',
        password: 'StrongPassword123!',
      });

      // Sign in again to create a second active session for owner
      const login2Res = await fetch(`${bundle.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      expect(login2Res.status).toBe(200);
      const session2Cookie = login2Res.headers
        .getSetCookie()
        .map((c) => c.split(';')[0]!)
        .find((c) => c.startsWith('ab_session='))!;
      expect(session2Cookie).toBeTruthy();

      // Insert 1 expired (unrevoked) session row for owner
      await bundle.dbHandle.db.insert(sessions).values({
        userId: owner.userId,
        tokenHash: 'expired-hash-phase11',
        csrfToken: 'expired-csrf-phase11',
        userAgent: 'Old Browser/1.0',
        expiresAt: new Date(Date.now() - 60_000),
      });

      const listRes = await fetch(`${bundle.baseUrl}/api/auth/sessions`, {
        headers: { Cookie: owner.cookie },
      });
      expect(listRes.status).toBe(200);
      expect(listRes.headers.get('cache-control')).toBe('private, no-store');
      const listJson = (await listRes.json()) as {
        sessions: Array<{ id: string; isCurrent: boolean }>;
      };
      expect(listJson.sessions).toHaveLength(2);
      expect(listJson.sessions.filter((s) => s.isCurrent)).toHaveLength(1);

      // Revoke all other owned sessions (omit Content-Type on empty DELETE body)
      const revokeRes = await fetch(`${bundle.baseUrl}/api/auth/sessions`, {
        method: 'DELETE',
        headers: {
          Cookie: owner.cookie,
          'X-CSRF-Token': owner.csrfToken,
        },
      });
      expect(revokeRes.status).toBe(200);
      expect(revokeRes.headers.get('cache-control')).toBe('no-store');
      expect(await revokeRes.json()).toEqual({ ok: true, revokedCount: 1 });

      // Current session stays valid; second session rejected; outsider stays valid
      expect((await fetch(`${bundle.baseUrl}/api/auth/me?view=identity`, { headers: { Cookie: owner.cookie } })).status).toBe(200);
      expect((await fetch(`${bundle.baseUrl}/api/auth/me?view=identity`, { headers: { Cookie: session2Cookie } })).status).toBe(401);
      expect((await fetch(`${bundle.baseUrl}/api/auth/me?view=identity`, { headers: { Cookie: outsider.cookie } })).status).toBe(200);
    } finally {
      await bundle.close();
    }
  });
});
