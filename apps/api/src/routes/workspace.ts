import { and, count, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { executionLogs, actionApprovals, mcpAccessTokens, mcpEndpoints, providerConnections, workflowRuns, workflowStepRuns, workflows } from '@actionbridge/db';
import { listCustomServers } from '@actionbridge/mcp-server/custom-servers';
import { hasRequiredScopes } from '@actionbridge/providers';
import { requireSession } from '../auth.js';
import type { ApiContext } from '../context.js';

const EXPIRING_TOKEN_WINDOW_MS = 72 * 3600_000;

export async function registerWorkspaceRoutes(app: FastifyInstance, ctx: ApiContext) {
  app.get('/api/workspace/status', async (request, reply) => {
    const { user } = await requireSession(request, ctx.db);
    const now = new Date();
    const fiveMinutesAgo = new Date(now.getTime() - 5 * 60_000);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 86400_000);
    const expiringCutoff = new Date(now.getTime() + EXPIRING_TOKEN_WINDOW_MS);
    const [endpoints, approvals, workflowApprovals, [runAlerts], [overdueRow], [expiringRow]] = await Promise.all([
      ctx.db.select({ enabled: mcpEndpoints.enabled }).from(mcpEndpoints)
        .where(eq(mcpEndpoints.userId, user.id)).limit(1),
      ctx.db.select({ count: count() }).from(actionApprovals).where(and(
        eq(actionApprovals.userId, user.id), eq(actionApprovals.status, 'pending'),
        gt(actionApprovals.expiresAt, now),
      )),
      ctx.db.select({ count: count() }).from(workflowRuns).innerJoin(workflowStepRuns, eq(workflowRuns.id, workflowStepRuns.workflowRunId))
        .where(and(eq(workflowRuns.userId, user.id), eq(workflowRuns.status, 'awaiting_approval'), eq(workflowStepRuns.status, 'awaiting_approval'), gt(workflowStepRuns.approvalExpiresAt, now))),
      ctx.db.select({
        interruptedRuns: sql<number>`count(*) filter (where ${workflowRuns.status} = 'needs_review')`.mapWith(Number),
        failedRuns7d: sql<number>`count(*) filter (where ${workflowRuns.status} = 'failed' and ${workflowRuns.createdAt} > ${sevenDaysAgo.toISOString()}::timestamptz)`.mapWith(Number),
      }).from(workflowRuns).where(eq(workflowRuns.userId, user.id)),
      ctx.db.select({ count: count() }).from(workflows).where(and(
        eq(workflows.userId, user.id),
        eq(workflows.enabled, true),
        eq(workflows.paused, false),
        eq(workflows.triggerType, 'schedule'),
        lt(workflows.nextRunAt, fiveMinutesAgo),
      )),
      ctx.db.select({ count: count() }).from(mcpAccessTokens).where(and(
        eq(mcpAccessTokens.userId, user.id),
        isNull(mcpAccessTokens.revokedAt),
        gt(mcpAccessTokens.expiresAt, now),
        lt(mcpAccessTokens.expiresAt, expiringCutoff),
      )),
    ]);
    const endpoint = endpoints[0];
    const interruptedRuns = runAlerts?.interruptedRuns ?? 0;
    const failedRuns7d = runAlerts?.failedRuns7d ?? 0;
    const overdueSchedules = overdueRow?.count ?? 0;
    const expiringTokens = expiringRow?.count ?? 0;
    return reply.header('Cache-Control', 'private, no-store').send({
      endpoint: endpoint ? { enabled: endpoint.enabled, url: `${ctx.getApiBaseUrl()}/mcp` } : null,
      pendingApprovals: (approvals[0]?.count ?? 0) + (workflowApprovals[0]?.count ?? 0),
      attention: {
        interruptedRuns,
        failedRuns7d,
        overdueSchedules,
        expiringTokens,
        totalAlerts: interruptedRuns + failedRuns7d + overdueSchedules + expiringTokens,
      },
    });
  });

  app.get('/api/workspace/overview', async (request, reply) => {
    const { user } = await requireSession(request, ctx.db);
    const now = new Date();
    const month = new Date();
    month.setUTCDate(1);
    month.setUTCHours(0, 0, 0, 0);
    const weekStart = new Date(Date.now() - 7 * 86400000);
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000);
    const expiringCutoff = new Date(now.getTime() + EXPIRING_TOKEN_WINDOW_MS);

    const [
      connections,
      [tokenStats],
      workflowCounts,
      workerHealth,
      [usage],
      [backlog],
      [activation],
      repeated,
      clients,
      recentWorkflows,
      customServers,
      [overdueRow],
    ] = await Promise.all([
      ctx.db.select({
        provider: providerConnections.provider, status: providerConnections.status,
        scopes: providerConnections.scopes, externalAccountName: providerConnections.externalAccountName,
        lastErrorMessage: providerConnections.lastErrorMessage,
      }).from(providerConnections).where(eq(providerConnections.userId, user.id)),
      ctx.db.select({
        activeTokens: count(),
        connectedClients: sql<number>`count(*) filter (where ${mcpAccessTokens.lastUsedAt} is not null)`.mapWith(Number),
        expiringTokensCount: sql<number>`count(*) filter (where ${mcpAccessTokens.expiresAt} is not null and ${mcpAccessTokens.expiresAt} <= ${expiringCutoff.toISOString()}::timestamptz)`.mapWith(Number),
      }).from(mcpAccessTokens).where(and(
        eq(mcpAccessTokens.userId, user.id), isNull(mcpAccessTokens.revokedAt),
        or(isNull(mcpAccessTokens.expiresAt), gt(mcpAccessTokens.expiresAt, now)),
      )),
      ctx.db.select({
        total: count(),
        active: sql<number>`count(*) filter (where ${workflows.enabled} and not ${workflows.paused})`.mapWith(Number),
      }).from(workflows).where(eq(workflows.userId, user.id)),
      ctx.checkWorkerHealth(),
      ctx.db.select({
        attempts: count(),
        successes: sql<number>`count(*) filter (where ${executionLogs.status} = 'success')`.mapWith(Number),
        activeDays: sql<number>`count(distinct date(${executionLogs.createdAt} at time zone 'UTC'))`.mapWith(Number),
        avgDurationMs: sql<number | null>`case when count(*) = 0 then null else round(avg(${executionLogs.durationMs}))::int end`.mapWith((v) => (v == null ? null : Number(v))),
      }).from(executionLogs).where(and(eq(executionLogs.userId, user.id), sql`${executionLogs.createdAt} >= ${month.toISOString()}`)),
      ctx.db.select({
        queued: sql<number>`count(*) filter (where ${workflowRuns.status} in ('queued','retrying'))`.mapWith(Number),
        review: sql<number>`count(*) filter (where ${workflowRuns.status} = 'needs_review')`.mapWith(Number),
        oldest: sql<string | null>`min(${workflowRuns.createdAt}) filter (where ${workflowRuns.status} in ('queued','retrying'))`,
      }).from(workflowRuns).where(eq(workflowRuns.userId, user.id)),
      ctx.db.select({ firstRead: executionLogs.createdAt }).from(executionLogs).where(and(
        eq(executionLogs.userId, user.id), eq(executionLogs.source, 'mcp'), eq(executionLogs.actionType, 'read'),
        eq(executionLogs.status, 'success'))).orderBy(executionLogs.createdAt).limit(1),
      ctx.db.select({ id: workflowRuns.workflowId }).from(workflowRuns)
        .where(and(eq(workflowRuns.userId, user.id), eq(workflowRuns.status, 'succeeded'),
          gt(workflowRuns.finishedAt, weekStart)))
        .groupBy(workflowRuns.workflowId)
        .having(sql`count(distinct date(${workflowRuns.finishedAt} at time zone 'UTC')) > 1`),
      // Names and activity timestamps only, for the Home screen. Token values and prefixes are never included.
      ctx.db.select({
        id: mcpAccessTokens.id,
        name: mcpAccessTokens.name,
        lastUsedAt: mcpAccessTokens.lastUsedAt,
        expiresAt: mcpAccessTokens.expiresAt,
      }).from(mcpAccessTokens)
        .where(and(eq(mcpAccessTokens.userId, user.id), isNull(mcpAccessTokens.revokedAt),
          or(isNull(mcpAccessTokens.expiresAt), gt(mcpAccessTokens.expiresAt, now))))
        .orderBy(sql`${mcpAccessTokens.lastUsedAt} desc nulls last`, desc(mcpAccessTokens.createdAt)).limit(4),
      ctx.db.select({ id: workflows.id, name: workflows.name, triggerType: workflows.triggerType,
        enabled: workflows.enabled, paused: workflows.paused }).from(workflows)
        .where(eq(workflows.userId, user.id)).orderBy(desc(workflows.updatedAt)).limit(4),
      listCustomServers(ctx.db, user.id),
      ctx.db.select({ count: count() }).from(workflows).where(and(
        eq(workflows.userId, user.id),
        eq(workflows.enabled, true),
        eq(workflows.paused, false),
        eq(workflows.triggerType, 'schedule'),
        lt(workflows.nextRunAt, fiveMinutesAgo),
      )),
    ]);

    const recentIds = recentWorkflows.map((w) => w.id);
    const latestRuns = recentIds.length > 0
      ? await ctx.db
          .selectDistinctOn([workflowRuns.workflowId], {
            workflowId: workflowRuns.workflowId,
            status: workflowRuns.status,
            createdAt: workflowRuns.createdAt,
          })
          .from(workflowRuns)
          .where(and(eq(workflowRuns.userId, user.id), inArray(workflowRuns.workflowId, recentIds)))
          .orderBy(workflowRuns.workflowId, desc(workflowRuns.createdAt), desc(workflowRuns.id))
      : [];
    const lastRunByWorkflow = new Map(
      latestRuns.map(({ workflowId, status, createdAt }) => [workflowId, { status, createdAt }])
    );
    const automations = recentWorkflows.map(({ id, ...workflow }) => ({
      ...workflow,
      lastRun: lastRunByWorkflow.get(id) ?? null,
    }));

    const byProvider = new Map(connections.map((connection) => [connection.provider, connection]));
    const integrations = ctx.registry.listProviders().map((provider) => {
      const connection = byProvider.get(provider.id);
      const toolsAvailableCount = connection?.status === 'connected'
        ? ctx.registry.listTools(provider.id).filter((tool) => hasRequiredScopes(tool, connection.scopes).ok).length
        : 0;
      return {
        provider: provider.id, displayName: provider.displayName, toolsAvailableCount,
        connection: {
          status: connection?.status ?? 'disconnected',
          externalAccountName: connection?.externalAccountName ?? null,
          lastErrorMessage: connection?.lastErrorMessage ?? null,
        },
      };
    });
    // The account's own MCP servers count as connected apps.
    for (const server of customServers) {
      integrations.push({
        provider: server.id as (typeof integrations)[number]['provider'], displayName: server.name, toolsAvailableCount: server.tools.length,
        connection: { status: 'connected', externalAccountName: server.url, lastErrorMessage: null },
      });
    }
    return reply.header('Cache-Control', 'private, no-store').send({
      repeatedWorkflows7d: repeated.length,
      firstReadSeconds: activation?.firstRead
        ? Math.max(0, Math.floor((activation.firstRead.getTime() - user.createdAt.getTime()) / 1000))
        : null,
      automation: workerHealth.status,
      worker: workerHealth,
      overdueSchedules: overdueRow?.count ?? 0,
      usage, backlog, firstRead: activation?.firstRead ?? null,
      integrations,
      activeTokens: tokenStats?.activeTokens ?? 0,
      connectedClients: tokenStats?.connectedClients ?? 0,
      expiringTokensCount: tokenStats?.expiringTokensCount ?? 0,
      workflows: workflowCounts[0] ?? { active: 0, total: 0 },
      clients: clients.map((client) => ({
        ...client,
        connected: Boolean(client.lastUsedAt),
        expiringSoon: Boolean(client.expiresAt && client.expiresAt.getTime() <= expiringCutoff.getTime()),
      })),
      automations,
    });
  });

  app.get('/api/workspace/alerts', async (request, reply) => {
    const { user } = await requireSession(request, ctx.db);
    const now = Date.now();
    const nowDate = new Date(now);
    const fiveMinutesAgo = new Date(now - 5 * 60_000);
    const oneDayAgo = new Date(now - 24 * 3600_000);
    const sevenDaysAgo = new Date(now - 7 * 86400_000);
    const expiringCutoff = new Date(now + EXPIRING_TOKEN_WINDOW_MS);

    const [worker, interrupted, failed, overdueSchedules, delayedRuns, staleQueued, expiringTokens] = await Promise.all([
      ctx.checkWorkerHealth(),
      ctx.db
        .select({
          runId: workflowRuns.id,
          workflowId: workflowRuns.workflowId,
          workflowName: workflows.name,
          errorMessage: workflowRuns.errorMessage,
          finishedAt: workflowRuns.finishedAt,
          createdAt: workflowRuns.createdAt,
        })
        .from(workflowRuns)
        .innerJoin(workflows, and(eq(workflowRuns.workflowId, workflows.id), eq(workflowRuns.userId, workflows.userId)))
        .where(and(eq(workflowRuns.userId, user.id), eq(workflowRuns.status, 'needs_review')))
        .orderBy(desc(workflowRuns.createdAt))
        .limit(10),
      ctx.db
        .select({
          runId: workflowRuns.id,
          workflowId: workflowRuns.workflowId,
          workflowName: workflows.name,
          errorMessage: workflowRuns.errorMessage,
          finishedAt: workflowRuns.finishedAt,
          createdAt: workflowRuns.createdAt,
        })
        .from(workflowRuns)
        .innerJoin(workflows, and(eq(workflowRuns.workflowId, workflows.id), eq(workflowRuns.userId, workflows.userId)))
        .where(and(
          eq(workflowRuns.userId, user.id),
          eq(workflowRuns.status, 'failed'),
          gt(workflowRuns.createdAt, sevenDaysAgo)
        ))
        .orderBy(desc(workflowRuns.createdAt))
        .limit(10),
      ctx.db
        .select({
          workflowId: workflows.id,
          workflowName: workflows.name,
          nextRunAt: workflows.nextRunAt,
        })
        .from(workflows)
        .where(and(
          eq(workflows.userId, user.id),
          eq(workflows.enabled, true),
          eq(workflows.paused, false),
          eq(workflows.triggerType, 'schedule'),
          lt(workflows.nextRunAt, fiveMinutesAgo)
        ))
        .orderBy(workflows.nextRunAt)
        .limit(10),
      ctx.db
        .select({
          runId: workflowRuns.id,
          workflowId: workflowRuns.workflowId,
          workflowName: workflows.name,
          status: workflowRuns.status,
          scheduledAt: sql<string | null>`${workflowRuns.triggerPayload}->>'scheduledAt'`,
          schedulingDelayMs: sql<number>`(${workflowRuns.triggerPayload}->>'schedulingDelayMs')::bigint`.mapWith(Number),
          createdAt: workflowRuns.createdAt,
        })
        .from(workflowRuns)
        .innerJoin(workflows, and(eq(workflowRuns.workflowId, workflows.id), eq(workflowRuns.userId, workflows.userId)))
        .where(and(
          eq(workflowRuns.userId, user.id),
          eq(workflowRuns.triggerSource, 'schedule'),
          gt(workflowRuns.createdAt, oneDayAgo),
          sql`(${workflowRuns.triggerPayload}->>'schedulingDelayMs') ~ '^[0-9]+$' and (${workflowRuns.triggerPayload}->>'schedulingDelayMs')::bigint > 300000`
        ))
        .orderBy(desc(workflowRuns.createdAt))
        .limit(10),
      ctx.db
        .select({
          runId: workflowRuns.id,
          workflowId: workflowRuns.workflowId,
          workflowName: workflows.name,
          status: workflowRuns.status,
          createdAt: workflowRuns.createdAt,
        })
        .from(workflowRuns)
        .innerJoin(workflows, and(eq(workflowRuns.workflowId, workflows.id), eq(workflowRuns.userId, workflows.userId)))
        .where(and(
          eq(workflowRuns.userId, user.id),
          inArray(workflowRuns.status, ['queued', 'retrying']),
          lt(workflowRuns.createdAt, fiveMinutesAgo)
        ))
        .orderBy(workflowRuns.createdAt)
        .limit(10),
      ctx.db
        .select({
          id: mcpAccessTokens.id,
          name: mcpAccessTokens.name,
          tokenPrefix: mcpAccessTokens.tokenPrefix,
          expiresAt: mcpAccessTokens.expiresAt,
          lastUsedAt: mcpAccessTokens.lastUsedAt,
        })
        .from(mcpAccessTokens)
        .where(and(
          eq(mcpAccessTokens.userId, user.id),
          isNull(mcpAccessTokens.revokedAt),
          gt(mcpAccessTokens.expiresAt, nowDate),
          lt(mcpAccessTokens.expiresAt, expiringCutoff)
        ))
        .orderBy(mcpAccessTokens.expiresAt)
        .limit(10),
    ]);

    const totalAttentionCount =
      interrupted.length +
      failed.length +
      overdueSchedules.length +
      delayedRuns.length +
      staleQueued.length +
      expiringTokens.length +
      (worker.ok ? 0 : 1);

    return reply.header('Cache-Control', 'private, no-store').send({
      worker,
      interrupted,
      failed,
      overdueSchedules,
      delayedRuns,
      staleQueued,
      expiringTokens,
      totalAttentionCount,
    });
  });
}
