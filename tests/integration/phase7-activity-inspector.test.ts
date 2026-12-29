import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  actionApprovals,
  executionLogs,
  providerConnections,
  toolPolicies,
  workflows,
  workflowRuns,
} from '@actionbridge/db';
import {
  computeLatencyPercentiles,
  serializeActivityCsv,
} from '../../apps/api/src/activity-analytics.js';
import { createTestServer, registerTestUser } from './helpers.js';

describe('Phase 7: Execution Inspector & Activity Analytics', () => {
  it('computes exact nearest-rank percentiles and neutralizes CSV formula injection', () => {
    expect(computeLatencyPercentiles([])).toEqual({
      avgMs: null,
      p50Ms: null,
      p95Ms: null,
      p99Ms: null,
      maxMs: null,
    });

    const stats = computeLatencyPercentiles([10, 20, 30, 40, 100]);
    expect(stats).toEqual({
      avgMs: 40,
      p50Ms: 30,
      p95Ms: 100,
      p99Ms: 100,
      maxMs: 100,
    });

    const csv = serializeActivityCsv([
      {
        createdAt: new Date('2026-12-20T10:00:00.000Z'),
        id: 'id-1',
        provider: 'github',
        toolName: 'github_list_repositories',
        actionType: 'read',
        source: 'mcp',
        agentName: '=CMD|calc',
        status: 'failed',
        durationMs: 120,
        errorCode: 'CONNECTION_NOT_READY',
        safeErrorMessage: '+SUM(1,2)',
        approvalId: null,
        correlationId: 'corr-1',
      },
    ]);
    expect(csv).toContain("'=CMD|calc");
    expect(csv).toContain("'+SUM(1,2)");
    expect(csv).not.toMatch(/^=CMD|,=CMD|,\+SUM/m);
  });

  it('filters by date range, actionType, latency, errors, aggregates analytics & automation trends, inspects forensic details, and exports safely', async () => {
    const bundle = await createTestServer();
    try {
      const owner = await registerTestUser(bundle.baseUrl, {
        email: 'phase7-owner@actionbridge.dev',
        name: 'Phase7 Owner',
        password: 'StrongPassword123!',
      });
      const outsider = await registerTestUser(bundle.baseUrl, {
        email: 'phase7-other@actionbridge.dev',
        name: 'Phase7 Outsider',
        password: 'StrongPassword123!',
      });

      const ownerHeaders = {
        'Content-Type': 'application/json',
        Cookie: owner.cookie,
        'X-CSRF-Token': owner.csrfToken,
      };
      const outsiderHeaders = {
        'Content-Type': 'application/json',
        Cookie: outsider.cookie,
      };

      const mintRes = await fetch(`${bundle.baseUrl}/api/mcp/tokens`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ name: 'Claude Inspector', scopes: ['mcp:read', 'mcp:write'] }),
      });
      expect(mintRes.status).toBe(201);
      const { token: agentToken, plainToken } = (await mintRes.json()) as {
        token: { id: string };
        plainToken: string;
      };

      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: owner.userId,
        provider: 'github',
        authMethod: 'oauth2',
        status: 'connected',
        externalAccountId: 'gh-1',
        externalAccountName: 'octo-owner',
        externalAccountEmail: 'octo@example.com',
        scopes: ['repo'],
      });

      await bundle.dbHandle.db
        .update(toolPolicies)
        .set({ enabled: true, requireApproval: true })
        .where(eq(toolPolicies.userId, owner.userId));

      const now = new Date();
      const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000);
      const tenDaysAgo = new Date(now.getTime() - 10 * 86_400_000);

      const [approvalRow] = await bundle.dbHandle.db
        .insert(actionApprovals)
        .values({
          userId: owner.userId,
          endpointId: owner.endpointId,
          provider: 'github',
          toolName: 'github_create_issue',
          riskLevel: 'write',
          argumentsHash: 'hash-1',
          argumentsPreview: { owner: 'octo', repo: 'app', title: 'Track analytics' },
          summary: 'Create GitHub issue in octo/app',
          status: 'consumed',
          requestedBySource: 'mcp',
          mcpTokenId: agentToken.id,
          createdAt: twoDaysAgo,
          decidedAt: new Date(twoDaysAgo.getTime() + 10_000),
          consumedAt: new Date(twoDaysAgo.getTime() + 15_000),
          expiresAt: new Date(twoDaysAgo.getTime() + 600_000),
        })
        .returning();

      const [wfRow] = await bundle.dbHandle.db
        .insert(workflows)
        .values({
          userId: owner.userId,
          name: 'Nightly GitHub Sync',
          triggerType: 'manual',
          steps: [{ id: 's1', name: 'Format', type: 'transform', outputTemplate: { ok: true } }],
        })
        .returning();

      const [wfRun] = await bundle.dbHandle.db
        .insert(workflowRuns)
        .values({
          workflowId: wfRow!.id,
          userId: owner.userId,
          triggerSource: 'manual',
          status: 'succeeded',
          createdAt: twoDaysAgo,
        })
        .returning();

      const insertedLogs = await bundle.dbHandle.db
        .insert(executionLogs)
        .values([
          {
            userId: owner.userId,
            endpointId: owner.endpointId,
            mcpTokenId: agentToken.id,
            provider: 'github',
            toolName: 'github_list_repositories',
            actionType: 'read',
            source: 'mcp',
            status: 'success',
            durationMs: 40,
            requestSummary: { authorization: 'Bearer SUPER_SECRET_VALUE', perPage: 10 },
            responseSummary: { items: [{ name: 'actionbridge' }], apiKey: 'SECRET_KEY_123' },
            internalErrorDetails: { stack: 'INTERNAL_SECRET_STACK' },
            correlationId: 'corr-gh-read',
            createdAt: twoDaysAgo,
          },
          {
            userId: owner.userId,
            endpointId: owner.endpointId,
            mcpTokenId: agentToken.id,
            approvalId: approvalRow!.id,
            provider: 'github',
            toolName: 'github_create_issue',
            actionType: 'write',
            source: 'mcp',
            status: 'success',
            durationMs: 220,
            requestSummary: { owner: 'octo', repo: 'app', title: 'Track analytics' },
            responseSummary: { number: 42 },
            correlationId: 'corr-gh-write',
            createdAt: twoDaysAgo,
          },
          {
            userId: owner.userId,
            endpointId: owner.endpointId,
            workflowRunId: wfRun!.id,
            provider: 'slack',
            toolName: 'slack_send_message',
            actionType: 'write',
            source: 'workflow',
            status: 'failed',
            durationMs: 610,
            errorCode: 'CONNECTION_NOT_READY',
            safeErrorMessage: 'Connect Slack before sending messages.',
            internalErrorDetails: { rawTrace: 'SHOULD_NEVER_EXPORT' },
            requestSummary: { channelId: 'C123', token: 'xoxb-secret-leak' },
            responseSummary: null,
            correlationId: 'corr-slack-fail',
            createdAt: now,
          },
          {
            userId: owner.userId,
            endpointId: owner.endpointId,
            mcpTokenId: agentToken.id,
            provider: 'notion',
            toolName: 'notion_create_page',
            actionType: 'write',
            source: 'mcp',
            status: 'denied',
            durationMs: 15,
            errorCode: 'FORBIDDEN_SCOPE',
            safeErrorMessage: 'Token lacks write permission.',
            requestSummary: { parentId: 'p1' },
            responseSummary: null,
            correlationId: 'corr-notion-deny',
            createdAt: tenDaysAgo,
          },
          {
            userId: outsider.userId,
            endpointId: outsider.endpointId,
            provider: 'github',
            toolName: 'github_list_repositories',
            actionType: 'read',
            source: 'explorer',
            status: 'success',
            durationMs: 999,
            requestSummary: { secretOwner: 'OUTSIDER_ONLY' },
            responseSummary: null,
            correlationId: 'corr-outsider',
            createdAt: now,
          },
        ])
        .returning();

      const ghWriteLogId = insertedLogs[1]!.id;
      const slackFailLogId = insertedLogs[2]!.id;

      // 1. Advanced filters & validation on GET /api/activity
      expect(
        (
          await fetch(`${bundle.baseUrl}/api/activity?from=not-a-date`, {
            headers: { Cookie: owner.cookie },
          })
        ).status
      ).toBe(400);
      expect(
        (
          await fetch(`${bundle.baseUrl}/api/activity?from=2026-06-10&to=2026-06-01`, {
            headers: { Cookie: owner.cookie },
          })
        ).status
      ).toBe(400);
      expect(
        (
          await fetch(`${bundle.baseUrl}/api/activity?minDurationMs=-5`, {
            headers: { Cookie: owner.cookie },
          })
        ).status
      ).toBe(400);

      const errOnlyRes = await fetch(`${bundle.baseUrl}/api/activity?hasError=true&minDurationMs=100`, {
        headers: { Cookie: owner.cookie },
      });
      expect(errOnlyRes.status).toBe(200);
      const errOnlyJson = (await errOnlyRes.json()) as {
        total: number;
        logs: Array<{ id: string }>;
      };
      expect(errOnlyJson.total).toBe(1);
      expect(errOnlyJson.logs[0]?.id).toBe(slackFailLogId);

      // 2. Analytics endpoint
      const analyticsRes = await fetch(`${bundle.baseUrl}/api/activity/analytics?days=14`, {
        headers: { Cookie: owner.cookie },
      });
      expect(analyticsRes.status).toBe(200);
      const analyticsText = await analyticsRes.text();
      expect(analyticsText).not.toContain(plainToken);
      expect(analyticsText).not.toContain('tokenHash');
      expect(analyticsText).not.toContain('tokenPrefix');
      expect(analyticsText).not.toContain('OUTSIDER_ONLY');

      const analytics = JSON.parse(analyticsText) as {
        summary: {
          totalExecutions: number;
          succeeded: number;
          failed: number;
          rejected: number;
          successRate: number;
          latency: { avgMs: number; p50Ms: number; p95Ms: number; p99Ms: number };
        };
        topIntegrations: Array<{ provider: string; total: number }>;
        topClients: Array<{ label: string; total: number }>;
        executionTrends: Array<{ date: string; total: number }>;
        automationSummary: { totalRuns: number; succeededRuns: number };
      };
      expect(analytics.summary.totalExecutions).toBe(4);
      expect(analytics.summary.succeeded).toBe(2);
      expect(analytics.summary.failed).toBe(1);
      expect(analytics.summary.rejected).toBe(1);
      expect(analytics.summary.successRate).toBe(50);
      expect(analytics.summary.latency.avgMs).toBe(221);
      expect(analytics.summary.latency.p50Ms).toBe(40);
      expect(analytics.topIntegrations[0]).toMatchObject({ provider: 'github', total: 2 });
      expect(analytics.topClients.find((c) => c.label === 'Claude Inspector')?.total).toBe(3);
      expect(analytics.executionTrends).toHaveLength(14);
      expect(analytics.automationSummary).toMatchObject({ totalRuns: 1, succeededRuns: 1 });

      // 3. Forensic detail inspection (GET /api/activity/:id)
      const detailWriteRes = await fetch(`${bundle.baseUrl}/api/activity/${ghWriteLogId}`, {
        headers: { Cookie: owner.cookie },
      });
      expect(detailWriteRes.status).toBe(200);
      const detailWriteJson = (await detailWriteRes.json()) as {
        execution: {
          account: { name: string } | null;
          client: { name: string } | null;
          permissionEvaluation: { decision: string };
          approvalHistory: { id: string; events: Array<{ label: string }> } | null;
        };
      };
      expect(detailWriteJson.execution.account?.name).toBe('octo-owner');
      expect(detailWriteJson.execution.client?.name).toBe('Claude Inspector');
      expect(detailWriteJson.execution.permissionEvaluation.decision).toBe('allowed');
      expect(detailWriteJson.execution.approvalHistory?.events.length).toBe(3);

      const detailFailRes = await fetch(`${bundle.baseUrl}/api/activity/${slackFailLogId}`, {
        headers: { Cookie: owner.cookie },
      });
      expect(detailFailRes.status).toBe(200);
      const detailFailText = await detailFailRes.text();
      expect(detailFailText).not.toContain('SHOULD_NEVER_EXPORT');
      expect(detailFailText).not.toContain('xoxb-secret-leak');
      const detailFailJson = JSON.parse(detailFailText) as {
        execution: {
          workflowContext: { workflowName: string } | null;
          failure: {
            explanation: string;
            recommendations: Array<{ actionHref?: string }>;
          } | null;
        };
      };
      expect(detailFailJson.execution.workflowContext?.workflowName).toBe('Nightly GitHub Sync');
      expect(detailFailJson.execution.failure?.explanation).toContain('Slack');
      expect(detailFailJson.execution.failure?.recommendations.map((r) => r.actionHref)).toEqual(
        expect.arrayContaining(['/integrations?app=slack', '/workflows'])
      );

      // Tenant isolation & invalid UUID on detail
      expect(
        (
          await fetch(`${bundle.baseUrl}/api/activity/${slackFailLogId}`, {
            headers: outsiderHeaders,
          })
        ).status
      ).toBe(404);
      expect(
        (
          await fetch(`${bundle.baseUrl}/api/activity/not-a-uuid`, {
            headers: { Cookie: owner.cookie },
          })
        ).status
      ).toBe(404);

      // 4. Complete filtered export (JSON + CSV) with secret redaction
      const jsonExportRes = await fetch(`${bundle.baseUrl}/api/activity/export?format=json&provider=github`, {
        headers: { Cookie: owner.cookie },
      });
      expect(jsonExportRes.status).toBe(200);
      const jsonExportText = await jsonExportRes.text();
      expect(jsonExportText).not.toContain('SUPER_SECRET_VALUE');
      expect(jsonExportText).not.toContain('SECRET_KEY_123');
      expect(jsonExportText).not.toContain('INTERNAL_SECRET_STACK');
      expect(jsonExportText).not.toContain('OUTSIDER_ONLY');
      const jsonExport = JSON.parse(jsonExportText) as {
        totalMatching: number;
        exportedCount: number;
        events: unknown[];
      };
      expect(jsonExport.totalMatching).toBe(2);
      expect(jsonExport.exportedCount).toBe(2);

      const csvExportRes = await fetch(`${bundle.baseUrl}/api/activity/export?format=csv`, {
        headers: { Cookie: owner.cookie },
      });
      expect(csvExportRes.status).toBe(200);
      expect(csvExportRes.headers.get('content-type')).toContain('text/csv');
      const csvText = await csvExportRes.text();
      expect(csvText).toContain('createdAt,id,provider,toolName');
      expect(csvText).toContain('slack_send_message');
      expect(csvText).not.toContain('OUTSIDER_ONLY');
      expect(csvText).not.toContain('SHOULD_NEVER_EXPORT');
    } finally {
      await bundle.close();
    }
  });
});
