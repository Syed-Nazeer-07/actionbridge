import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { buildConnectionAad, providerConnections } from '@actionbridge/db';
import {
  GCAL_SCOPE_EVENTS,
  GITHUB_SCOPE_PUBLIC_REPO,
  GITHUB_SCOPE_READ_USER,
  GITHUB_SCOPE_REPO,
} from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { extractSafeResourceLinks } from '../../apps/api/src/routes/approvals.js';
import { createTestServer, registerTestUser } from './helpers.js';

const PASSWORD = 'StrongPassword123!';

describe('Phase 4 Approval System Improvements', () => {
  it('enriches requests with client/account/destination/irreversibility, exposes direct links, tracks approved vs executed with receipts and failure explanations, and preserves replay protection', async () => {
    let failGithubIssue = false;
    let issueSeq = 10;

    const bundle = await createTestServer({
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url === 'https://api.github.com/repos/acme/demo/issues' && init?.method === 'POST') {
          if (failGithubIssue) {
            return new Response(JSON.stringify({ message: 'Upstream failure' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          issueSeq += 1;
          const body = JSON.parse(String(init.body ?? '{}')) as { title: string };
          return Response.json(
            {
              id: 800 + issueSeq,
              number: issueSeq,
              title: body.title,
              state: 'open',
              html_url: `https://github.com/acme/demo/issues/${issueSeq}`,
            },
            { status: 201 }
          );
        }
        return new Response(`Unhandled upstream URL: ${url}`, { status: 404 });
      },
    });

    try {
      const alice = await registerTestUser(bundle.baseUrl, {
        email: `phase4-alice-${randomUUID()}@actionbridge.dev`,
        name: 'Alice Approver',
        password: PASSWORD,
      });
      const bob = await registerTestUser(bundle.baseUrl, {
        email: `phase4-bob-${randomUUID()}@actionbridge.dev`,
        name: 'Bob Isolated',
        password: PASSWORD,
      });

      const keyring = parseKeyringFromEnv(bundle.server.ctx.env);
      const ghEnc = encryptSecret(
        'ghp_phase4_token',
        buildConnectionAad(alice.userId, 'github'),
        keyring
      );
      const gcalEnc = encryptSecret(
        'ya29.phase4_gcal',
        buildConnectionAad(alice.userId, 'google-calendar'),
        keyring
      );

      await bundle.dbHandle.db.insert(providerConnections).values([
        {
          userId: alice.userId,
          provider: 'github',
          authMethod: 'oauth2',
          status: 'connected',
          externalAccountId: 'gh_alice',
          externalAccountName: 'alice-gh',
          scopes: [GITHUB_SCOPE_READ_USER, GITHUB_SCOPE_PUBLIC_REPO, GITHUB_SCOPE_REPO],
          encryptedAccessToken: ghEnc.ciphertext,
          encryptionKeyVersion: ghEnc.keyVersion,
        },
        {
          userId: alice.userId,
          provider: 'google-calendar',
          authMethod: 'oauth2',
          status: 'connected',
          externalAccountId: 'gcal_alice',
          externalAccountName: 'Alice Calendar',
          externalAccountEmail: 'alice@example.com',
          scopes: [GCAL_SCOPE_EVENTS],
          encryptedAccessToken: gcalEnc.ciphertext,
          encryptionKeyVersion: gcalEnc.keyVersion,
        },
      ]);

      const aliceHeaders = {
        'Content-Type': 'application/json',
        Cookie: alice.cookie,
        'X-CSRF-Token': alice.csrfToken,
      };

      for (const toolName of ['github_create_issue', 'gcal_delete_event']) {
        expect(
          (
            await fetch(`${bundle.baseUrl}/api/mcp/tools/${toolName}`, {
              method: 'PATCH',
              headers: aliceHeaders,
              body: JSON.stringify({ enabled: true, requireApproval: true }),
            })
          ).status
        ).toBe(200);
      }

      const tokenRes = await fetch(`${bundle.baseUrl}/api/mcp/tokens`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          name: 'Cursor Phase 4',
          scopes: ['mcp:tools'],
          allowedProviders: ['github', 'google-calendar'],
          expiresInDays: 7,
        }),
      });
      expect(tokenRes.status).toBe(201);
      const tokenBody = (await tokenRes.json()) as { plainToken: string; token: { id: string } };

      const client = new Client({ name: 'phase4-client', version: '1.0.0' }, { capabilities: {} });
      const transport = new StreamableHTTPClientTransport(new URL(`${bundle.baseUrl}/mcp`), {
        authProvider: { token: async () => tokenBody.plainToken },
      });
      await client.connect(transport);

      // 1. Trigger a GitHub write approval via MCP -> check direct link in APPROVAL_REQUIRED metadata.
      const issueReq = await client.callTool({
        name: 'github_create_issue',
        arguments: { owner: 'acme', repo: 'demo', title: 'Phase 4 receipt test', body: 'Hello' },
      });
      expect(issueReq.isError).toBe(true);
      const issueErr = JSON.parse((issueReq.content[0] as { text: string }).text) as {
        error: { code: string; metadata: { approvalId: string; approvalUrl: string } };
      };
      expect(issueErr.error.code).toBe('APPROVAL_REQUIRED');
      const issueApprovalId = issueErr.error.metadata.approvalId;
      expect(issueErr.error.metadata.approvalUrl).toContain(`/approvals?request=${issueApprovalId}`);

      // Trigger a destructive Calendar delete approval.
      const deleteReq = await client.callTool({
        name: 'gcal_delete_event',
        arguments: { calendarId: 'primary', eventId: 'evt-danger-99' },
      });
      expect(deleteReq.isError).toBe(true);
      const deleteErr = JSON.parse((deleteReq.content[0] as { text: string }).text) as {
        error: { metadata: { approvalId: string } };
      };
      const deleteApprovalId = deleteErr.error.metadata.approvalId;

      // 2. Pending list + direct GET /api/approvals/:id return enriched fields & tenant isolation.
      const pendingList = (await (
        await fetch(`${bundle.baseUrl}/api/approvals?status=pending`, { headers: { Cookie: alice.cookie } })
      ).json()) as {
        approvals: Array<Record<string, any>>;
      };
      expect(pendingList.approvals).toHaveLength(2);

      const issueDirectRes = await fetch(`${bundle.baseUrl}/api/approvals/${issueApprovalId}`, {
        headers: { Cookie: alice.cookie },
      });
      expect(issueDirectRes.status).toBe(200);
      const issueDirect = (await issueDirectRes.json()) as {
        kind: string;
        approval: Record<string, any>;
      };
      expect(issueDirect.kind).toBe('action');
      expect(issueDirect.approval).toMatchObject({
        id: issueApprovalId,
        directPath: `/approvals?request=${issueApprovalId}`,
        destination: 'acme/demo',
        executionStatus: 'awaiting_review',
        requestedPermissions: [GITHUB_SCOPE_REPO],
        receipt: null,
        client: { name: 'Cursor Phase 4', source: 'mcp' },
        account: { provider: 'github', externalAccountName: 'alice-gh' },
        operation: { toolName: 'github_create_issue', riskLevel: 'write', irreversible: false },
      });

      const deleteDirect = (await (
        await fetch(`${bundle.baseUrl}/api/approvals/${deleteApprovalId}`, {
          headers: { Cookie: alice.cookie },
        })
      ).json()) as { approval: Record<string, any> };
      expect(deleteDirect.approval.operation).toMatchObject({
        toolName: 'gcal_delete_event',
        riskLevel: 'destructive',
        irreversible: true,
      });
      expect(deleteDirect.approval.operation.irreversibilityWarning).toContain('Irreversible destructive action');

      // Cross-tenant GET /api/approvals/:id MUST return 404.
      expect(
        (
          await fetch(`${bundle.baseUrl}/api/approvals/${issueApprovalId}`, {
            headers: { Cookie: bob.cookie },
          })
        ).status
      ).toBe(404);

      // 3. Approve once -> status clearly shows Approved · awaiting client retry, NOT executed yet!
      const approveRes = await fetch(`${bundle.baseUrl}/api/approvals/${issueApprovalId}/approve`, {
        method: 'POST',
        headers: aliceHeaders,
        body: '{}',
      });
      expect(approveRes.status).toBe(200);
      const afterApprove = (await (
        await fetch(`${bundle.baseUrl}/api/approvals/${issueApprovalId}`, {
          headers: { Cookie: alice.cookie },
        })
      ).json()) as { approval: Record<string, any> };
      expect(afterApprove.approval.status).toBe('approved');
      expect(afterApprove.approval.executionStatus).toBe('approved_awaiting_client_retry');
      expect(afterApprove.approval.receipt).toBeNull();

      // 4. Client retries exact request with _approvalId -> executes once, records receipt + HTTPS resource link!
      const execCall = await client.callTool({
        name: 'github_create_issue',
        arguments: {
          owner: 'acme',
          repo: 'demo',
          title: 'Phase 4 receipt test',
          body: 'Hello',
          _approvalId: issueApprovalId,
        },
      });
      expect(execCall.isError).toBeFalsy();

      const afterExec = (await (
        await fetch(`${bundle.baseUrl}/api/approvals/${issueApprovalId}`, {
          headers: { Cookie: alice.cookie },
        })
      ).json()) as { approval: Record<string, any> };
      expect(afterExec.approval.status).toBe('consumed');
      expect(afterExec.approval.executionStatus).toBe('executed_succeeded');
      expect(afterExec.approval.receipt).toMatchObject({
        status: 'success',
        resourceLinks: [{ label: 'Open resource', url: 'https://github.com/acme/demo/issues/11' }],
      });
      expect(afterExec.approval.timeline.map((t: { stage: string }) => t.stage)).toEqual([
        'requested',
        'decided',
        'executed',
      ]);

      // Single-use replay MUST still fail.
      const replay = await client.callTool({
        name: 'github_create_issue',
        arguments: {
          owner: 'acme',
          repo: 'demo',
          title: 'Phase 4 receipt test',
          body: 'Hello',
          _approvalId: issueApprovalId,
        },
      });
      expect(replay.isError).toBe(true);

      // 5. Revoke an unused approval (approved -> denied) blocks subsequent execution.
      await fetch(`${bundle.baseUrl}/api/approvals/${deleteApprovalId}/approve`, {
        method: 'POST',
        headers: aliceHeaders,
        body: '{}',
      });
      const revokeRes = await fetch(`${bundle.baseUrl}/api/approvals/${deleteApprovalId}/deny`, {
        method: 'POST',
        headers: aliceHeaders,
        body: '{}',
      });
      expect(revokeRes.status).toBe(200);
      const revokedDetail = (await (
        await fetch(`${bundle.baseUrl}/api/approvals/${deleteApprovalId}`, {
          headers: { Cookie: alice.cookie },
        })
      ).json()) as { approval: Record<string, any> };
      expect(revokedDetail.approval.executionStatus).toBe('rejected_or_revoked');

      const blockedAfterRevoke = await client.callTool({
        name: 'gcal_delete_event',
        arguments: {
          calendarId: 'primary',
          eventId: 'evt-danger-99',
          _approvalId: deleteApprovalId,
        },
      });
      expect(blockedAfterRevoke.isError).toBe(true);

      // 6. Failure receipt after approval: approve request then fail upstream execution -> executed_failed receipt!
      const failReq = await client.callTool({
        name: 'github_create_issue',
        arguments: { owner: 'acme', repo: 'demo', title: 'Will fail upstream' },
      });
      const failApprovalId = (
        JSON.parse((failReq.content[0] as { text: string }).text) as {
          error: { metadata: { approvalId: string } };
        }
      ).error.metadata.approvalId;

      await fetch(`${bundle.baseUrl}/api/approvals/${failApprovalId}/approve`, {
        method: 'POST',
        headers: aliceHeaders,
        body: '{}',
      });
      failGithubIssue = true;
      const failedExec = await client.callTool({
        name: 'github_create_issue',
        arguments: {
          owner: 'acme',
          repo: 'demo',
          title: 'Will fail upstream',
          _approvalId: failApprovalId,
        },
      });
      expect(failedExec.isError).toBe(true);

      const failedDetail = (await (
        await fetch(`${bundle.baseUrl}/api/approvals/${failApprovalId}`, {
          headers: { Cookie: alice.cookie },
        })
      ).json()) as { approval: Record<string, any> };
      expect(failedDetail.approval.executionStatus).toBe('executed_failed');
      expect(failedDetail.approval.receipt).toMatchObject({
        status: 'failed',
      });
      expect(failedDetail.approval.receipt.safeErrorMessage).toBeTruthy();

      // 7. History endpoint surfaces decided client approvals cleanly.
      const historyBody = (await (
        await fetch(`${bundle.baseUrl}/api/approvals?status=history`, {
          headers: { Cookie: alice.cookie },
        })
      ).json()) as { approvals: Array<{ id: string }> };
      expect(historyBody.approvals.map((a) => a.id)).toEqual(
        expect.arrayContaining([issueApprovalId, deleteApprovalId, failApprovalId])
      );

      // 8. extractSafeResourceLinks strictly strips unsafe non-HTTPS URLs.
      expect(
        extractSafeResourceLinks({
          url: 'https://github.com/acme/demo/issues/99',
          html_url: 'javascript:alert(1)',
          webViewLink: 'http://insecure.example.com/item',
          link: 'data:text/html,xss',
        })
      ).toEqual([{ label: 'Open resource', url: 'https://github.com/acme/demo/issues/99' }]);

      await client.close();
    } finally {
      await bundle.close();
    }
  });
});
