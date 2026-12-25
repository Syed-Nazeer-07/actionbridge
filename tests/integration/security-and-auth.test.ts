import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  buildConnectionAad,
  providerConnections,
  rotateEncryptedConnections,
  workflowRuns,
  users,
} from '@actionbridge/db';
import {
  assertSafeExternalUrl,
  decryptSecret,
  downloadSafeMedia,
  resolveMediaTarget,
  encryptSecret,
  isPrivateOrReservedIp,
  parseKeyringFromEnv,
  redactSecrets,
} from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

describe('Security, Authentication, Encryption, SSRF & Tenant Isolation', () => {
  it('enforces AES-256-GCM AAD tenant binding, key rotation, secret redaction, and SSRF guardrails', async () => {
    const keyringV1 = parseKeyringFromEnv({
      ENCRYPTION_MASTER_KEYS:
        '1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef,2:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
      ENCRYPTION_ACTIVE_KEY_VERSION: '1',
    });

    const aadUserA = buildConnectionAad('user-a', 'github');
    const aadUserB = buildConnectionAad('user-b', 'github');
    const enc = encryptSecret('ghp_super_secret_token_123456789', aadUserA, keyringV1);

    expect(enc.ciphertext.startsWith('v1:')).toBe(true);
    expect(decryptSecret(enc.ciphertext, aadUserA, keyringV1)).toBe(
      'ghp_super_secret_token_123456789'
    );
    expect(() => decryptSecret(enc.ciphertext, aadUserB, keyringV1)).toThrow();

    // Redaction
    const redacted = redactSecrets({
      accessToken: 'ya29.secret_value_abc123',
      nested: { message: 'Failed with Bearer my_secret_bearer_token and xoxb-1234567890-abcdef' },
    });
    expect(redacted.accessToken).toBe('[REDACTED]');
    expect(redacted.nested.message).not.toContain('my_secret_bearer_token');
    expect(redacted.nested.message).not.toContain('xoxb-1234567890');

    // SSRF checks
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('10.20.30.40')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);

    await expect(assertSafeExternalUrl('http://example.com/video.mp4')).rejects.toThrow();
    await expect(assertSafeExternalUrl('https://127.0.0.1/video.mp4')).rejects.toThrow();
    await expect(assertSafeExternalUrl('https://169.254.169.254/latest/meta-data')).rejects.toThrow();
    await expect(
      assertSafeExternalUrl('https://cdn.example.com/video.mp4', {
        resolveDns: async () => [{ address: '192.168.1.50' }],
      })
    ).rejects.toThrow();

    const safe = await assertSafeExternalUrl('https://cdn.example.com/video.mp4', {
      allowedHosts: ['cdn.example.com'],
      resolveDns: async () => [{ address: '93.184.216.34' }],
    });
    expect(safe.hostname).toBe('cdn.example.com');
  });

  it('pins media DNS, refuses redirects and limits streamed bytes', async () => {
    const target = await resolveMediaTarget('https://cdn.example.com/video', {
      resolveDns: async () => [{ address: '93.184.216.34' }],
    });
    expect(target.address).toBe('93.184.216.34');
    expect(target.url.hostname).toBe('cdn.example.com');
    await expect(resolveMediaTarget('https://cdn.example.com/video', {
      resolveDns: async () => [{ address: '93.184.216.34' }, { address: '127.0.0.1' }],
    })).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(resolveMediaTarget('https://[::ffff:7f00:1]/video')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(resolveMediaTarget('https://93.184.216.34:8443/video')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    const url = 'https://93.184.216.34/video';
    await expect(downloadSafeMedia(url, {
      maxBytes: 8,
      testFetch: async (_input, init) => {
        expect(init?.redirect).toBe('manual');
        return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/' } });
      },
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(downloadSafeMedia(url, {
      maxBytes: 4, testFetch: async () => new Response(new Uint8Array(8)),
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(downloadSafeMedia(url, {
      maxBytes: 4, testFetch: async () => new Response(new Uint8Array(2), { headers: { 'content-length': '1000' } }),
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(downloadSafeMedia(url, {
      maxBytes: 8, testFetch: async () => new Response(new Uint8Array(2), { headers: { 'content-encoding': 'gzip' } }),
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const media = await downloadSafeMedia(url, {
      maxBytes: 4, testFetch: async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'video/mp4', 'content-length': '3' } }),
    });
    expect([...media.bytes]).toEqual([1, 2, 3]);
  });

  it('keeps the compact workspace endpoints private and tenant-scoped', async () => {
    const bundle = await createTestServer();
    try {
      for (const path of ['/api/workspace/status', '/api/workspace/overview']) {
        const anonymous = await fetch(bundle.baseUrl + path);
        expect(anonymous.status).toBe(401);
      }
      const alice = await registerTestUser(bundle.baseUrl, {
        email: 'summary-alice@actionbridge.dev', name: 'Alice', password: 'StrongPassword123!',
      });
      const bob = await registerTestUser(bundle.baseUrl, {
        email: 'summary-bob@actionbridge.dev', name: 'Bob', password: 'StrongPassword123!',
      });
      const created = await fetch(bundle.baseUrl + '/api/workflows', {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': alice.csrfToken },
        body: JSON.stringify({
          name: 'Private workflow', triggerType: 'manual',
          steps: [{ id: 'format', name: 'Format', type: 'transform', outputTemplate: { message: 'test' } }],
        }),
      });
      expect(created.status).toBe(201);
      const { workflow } = await created.json();
      const minted = await fetch(bundle.baseUrl + '/api/mcp/tokens', {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': alice.csrfToken },
        body: JSON.stringify({ name: 'Private client' }),
      });
      expect(minted.ok).toBe(true);
      const { plainToken } = await minted.json();
      await bundle.dbHandle.db.insert(workflowRuns).values([0, 1, 2].map(days => ({
        userId: alice.userId, workflowId: workflow.id, status: 'succeeded' as const,
        triggerSource: 'manual', finishedAt: new Date(Date.now() - days * 86400000),
      })));
      const aliceView = await fetch(bundle.baseUrl + '/api/workspace/overview', { headers: { Cookie: alice.cookie } });
      const bobView = await fetch(bundle.baseUrl + '/api/workspace/overview', { headers: { Cookie: bob.cookie } });
      expect(aliceView.headers.get('cache-control')).toBe('private, no-store');
      const alicePayload = await aliceView.json();
      expect(alicePayload).toMatchObject({
        repeatedWorkflows7d: 1, firstReadSeconds: null, workflows: { active: 1, total: 1 },
        clients: [{ name: 'Private client', lastUsedAt: null }],
        automations: [{ name: 'Private workflow', triggerType: 'manual', lastRun: { status: 'succeeded' } }],
      });
      // Home lists names only: no token secret, prefix or step contents.
      expect(JSON.stringify(alicePayload)).not.toContain(plainToken.slice(0, 16));
      expect(await bobView.json()).toMatchObject({ repeatedWorkflows7d: 0, workflows: { active: 0, total: 0 }, clients: [], automations: [] });
    } finally {
      await bundle.close();
    }
  });

  it('supports auth, CSRF protection, session revocation, key rotation, tenant isolation, and cascade delete', async () => {
    let revokedUpstreamCalled = false;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 101, login: 'alice-gh', email: 'alice@example.com' }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-OAuth-Scopes': 'read:user, repo',
            },
          }
        );
      }
      if (url.startsWith('https://oauth2.googleapis.com/revoke')) {
        revokedUpstreamCalled = true;
        return new Response('', { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    };

    const bundle = await createTestServer({ fetchImpl: mockFetch });
    try {
      const alice = await registerTestUser(bundle.baseUrl, {
        email: 'alice@actionbridge.dev',
        name: 'Alice',
        password: 'StrongPassword123!',
      });
      const bob = await registerTestUser(bundle.baseUrl, {
        email: 'bob@actionbridge.dev',
        name: 'Bob',
        password: 'StrongPassword456!',
      });

      // CSRF rejection on state-changing endpoint without X-CSRF-Token
      const noCsrfRes = await fetch(`${bundle.baseUrl}/api/mcp/tokens`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ name: 'Bad CSRF Token' }),
      });
      expect(noCsrfRes.status).toBe(403);

      // Connect GitHub PAT for Alice
      const connectRes = await fetch(`${bundle.baseUrl}/api/integrations/github/connect-token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: alice.cookie,
          'X-CSRF-Token': alice.csrfToken,
        },
        body: JSON.stringify({ authMethod: 'pat', token: 'ghp_alice_valid_token_999' }),
      });
      expect(connectRes.status).toBe(200);

      // Confirm stored DB token is encrypted and raw token never appears in GET /api/integrations
      const [storedConn] = await bundle.dbHandle.db
        .select()
        .from(providerConnections)
        .where(eq(providerConnections.userId, alice.userId));
      expect(storedConn?.encryptedAccessToken).toBeTruthy();
      expect(storedConn?.encryptedAccessToken).not.toContain('ghp_alice_valid_token_999');

      const intListRes = await fetch(`${bundle.baseUrl}/api/integrations`, {
        headers: { Cookie: alice.cookie },
      });
      const intText = await intListRes.text();
      expect(intText).not.toContain('ghp_alice_valid_token_999');

      // Rotate key from v1 to v2
      const keyringV2 = parseKeyringFromEnv({
        ENCRYPTION_MASTER_KEYS:
          '1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef,2:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
        ENCRYPTION_ACTIVE_KEY_VERSION: '2',
      });
      const rotated = await rotateEncryptedConnections(bundle.dbHandle.db, keyringV2);
      expect(rotated.rotatedCount).toBe(1);
      expect(rotated.targetKeyVersion).toBe(2);

      const [afterRotate] = await bundle.dbHandle.db
        .select()
        .from(providerConnections)
        .where(eq(providerConnections.userId, alice.userId));
      expect(afterRotate?.encryptedAccessToken?.startsWith('v2:')).toBe(true);
      expect(
        decryptSecret(
          afterRotate!.encryptedAccessToken!,
          buildConnectionAad(alice.userId, 'github'),
          keyringV2
        )
      ).toBe('ghp_alice_valid_token_999');

      // Cross-tenant isolation: Bob cannot see Alice's GitHub connection or revoke Alice's token or endpoint
      const bobInts = (await (
        await fetch(`${bundle.baseUrl}/api/integrations`, {
          headers: { Cookie: bob.cookie },
        })
      ).json()) as { integrations: Array<{ provider: string; connection: { status: string } }> };
      const bobGh = bobInts.integrations.find((i) => i.provider === 'github');
      expect(bobGh?.connection.status).toBe('disconnected');

      // Mint Alice token & verify Bob cannot revoke it
      const aliceTokenRes = await fetch(`${bundle.baseUrl}/api/mcp/tokens`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: alice.cookie,
          'X-CSRF-Token': alice.csrfToken,
        },
        body: JSON.stringify({ name: 'Alice Client' }),
      });
      const aliceTokenJson = (await aliceTokenRes.json()) as { token: { id: string } };

      const bobRevokeRes = await fetch(
        `${bundle.baseUrl}/api/mcp/tokens/${aliceTokenJson.token.id}`,
        {
          method: 'DELETE',
          headers: {
            Cookie: bob.cookie,
            'X-CSRF-Token': bob.csrfToken,
          },
        }
      );
      expect(bobRevokeRes.status).toBe(404);

      // Session management & revocation
      const login2Res = await fetch(`${bundle.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'alice@actionbridge.dev',
          password: 'StrongPassword123!',
        }),
      });
      expect(login2Res.status).toBe(200);
      const sessListRes = await fetch(`${bundle.baseUrl}/api/auth/sessions`, {
        headers: { Cookie: alice.cookie },
      });
      const sessData = (await sessListRes.json()) as {
        sessions: Array<{ id: string; isCurrent: boolean }>;
      };
      expect(sessData.sessions.length).toBe(2);
      const otherSess = sessData.sessions.find((s) => !s.isCurrent)!;
      const revSessRes = await fetch(`${bundle.baseUrl}/api/auth/sessions/${otherSess.id}`, {
        method: 'DELETE',
        headers: { Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
      });
      expect(revSessRes.status).toBe(200);

      // Add a YouTube connection for Alice directly to verify upstream revoke on account delete
      const encYt = encryptSecret(
        'ya29.alice_yt_token',
        buildConnectionAad(alice.userId, 'youtube'),
        keyringV2
      );
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: alice.userId,
        provider: 'youtube',
        authMethod: 'oauth2',
        status: 'connected',
        externalAccountId: 'UC123',
        externalAccountName: 'Alice YT',
        scopes: ['https://www.googleapis.com/auth/youtube.readonly'],
        encryptedAccessToken: encYt.ciphertext,
        encryptionKeyVersion: 2,
      });

      // Account deletion requires valid password
      const badDelRes = await fetch(`${bundle.baseUrl}/api/auth/account`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Cookie: alice.cookie,
          'X-CSRF-Token': alice.csrfToken,
        },
        body: JSON.stringify({ password: 'WrongPassword!' }),
      });
      expect(badDelRes.status).toBe(401);

      const goodDelRes = await fetch(`${bundle.baseUrl}/api/auth/account`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Cookie: alice.cookie,
          'X-CSRF-Token': alice.csrfToken,
        },
        body: JSON.stringify({ password: 'StrongPassword123!' }),
      });
      expect(goodDelRes.status).toBe(200);
      expect(revokedUpstreamCalled).toBe(true);

      const remainingAlice = await bundle.dbHandle.db
        .select()
        .from(users)
        .where(eq(users.id, alice.userId));
      expect(remainingAlice.length).toBe(0);
    } finally {
      await bundle.close();
    }
  });
});
