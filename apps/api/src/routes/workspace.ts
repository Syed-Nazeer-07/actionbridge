import { and, count, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { executionLogs, actionApprovals, mcpAccessTokens, mcpEndpoints, providerConnections, workflowRuns, workflowStepRuns, workflows } from '@actionbridge/db';
import { listCustomServers } from '@actionbridge/mcp-server/custom-servers';
import { hasRequiredScopes } from '@actionbridge/providers';
import { requireSession } from '../auth.js';
import type { ApiContext } from '../context.js';

export async function registerWorkspaceRoutes(app: FastifyInstance, ctx: ApiContext) {
  app.get('/api/workspace/status', async (request, reply) => {
    const { user } = await requireSession(request, ctx.db);
    const [endpoints, approvals, workflowApprovals] = await Promise.all([
      ctx.db.select({ enabled: mcpEndpoints.enabled }).from(mcpEndpoints)
        .where(eq(mcpEndpoints.userId, user.id)).limit(1),
      ctx.db.select({ count: count() }).from(actionApprovals).where(and(
        eq(actionApprovals.userId, user.id), eq(actionApprovals.status, 'pending'),
        gt(actionApprovals.expiresAt, new Date()),
      )),
      ctx.db.select({count:count()}).from(workflowRuns).innerJoin(workflowStepRuns,eq(workflowRuns.id,workflowStepRuns.workflowRunId))
        .where(and(eq(workflowRuns.userId,user.id),eq(workflowRuns.status,'awaiting_approval'),eq(workflowStepRuns.status,'awaiting_approval'),gt(workflowStepRuns.approvalExpiresAt,new Date()))),
    ]);
    const endpoint = endpoints[0];
    return reply.header('Cache-Control', 'private, no-store').send({
      endpoint: endpoint ? { enabled: endpoint.enabled, url: `${ctx.getApiBaseUrl()}/mcp` } : null,
      pendingApprovals: (approvals[0]?.count ?? 0) + (workflowApprovals[0]?.count ?? 0),
    });
  });

  app.get('/api/workspace/overview', async (request, reply) => {
    const { user } = await requireSession(request, ctx.db);
    const [connections, tokens, workflowCounts] = await Promise.all([
      ctx.db.select({
        provider: providerConnections.provider, status: providerConnections.status,
        scopes: providerConnections.scopes, externalAccountName: providerConnections.externalAccountName,
        lastErrorMessage: providerConnections.lastErrorMessage,
      }).from(providerConnections).where(eq(providerConnections.userId, user.id)),
      ctx.db.select({ count: count() }).from(mcpAccessTokens).where(and(
        eq(mcpAccessTokens.userId, user.id), isNull(mcpAccessTokens.revokedAt),
        or(isNull(mcpAccessTokens.expiresAt), gt(mcpAccessTokens.expiresAt, new Date())),
      )),
      ctx.db.select({
        total: count(),
        active: sql<number>`count(*) filter (where ${workflows.enabled} and not ${workflows.paused})`.mapWith(Number),
      }).from(workflows).where(eq(workflows.userId, user.id)),
    ]);
    const month = new Date();
    month.setUTCDate(1);
    month.setUTCHours(0,0,0,0);
    const weekStart = new Date(Date.now() - 7 * 86400000);
    const [automation, [usage], [backlog], [activation], repeated] = await Promise.all([
      ctx.automationHealth(),
      ctx.db.select({
        attempts: count(),
        successes: sql<number>`count(*) filter (where ${executionLogs.status} = 'success')`.mapWith(Number),
        activeDays: sql<number>`count(distinct date(${executionLogs.createdAt} at time zone 'UTC'))`.mapWith(Number),
      }).from(executionLogs).where(and(eq(executionLogs.userId, user.id), sql`${executionLogs.createdAt} >= ${month.toISOString()}`)),
      ctx.db.select({
        queued: sql<number>`count(*) filter (where ${workflowRuns.status} in ('queued','retrying'))`.mapWith(Number),
        review: sql<number>`count(*) filter (where ${workflowRuns.status} = 'needs_review')`.mapWith(Number),
        oldest: sql<string | null>`min(${workflowRuns.createdAt}) filter (where ${workflowRuns.status} in ('queued','retrying'))`,
      }).from(workflowRuns).where(eq(workflowRuns.userId, user.id)),
      ctx.db.select({ firstRead: executionLogs.createdAt }).from(executionLogs).where(and(
        eq(executionLogs.userId,user.id), eq(executionLogs.source,'mcp'), eq(executionLogs.actionType,'read'),
        eq(executionLogs.status,'success'))).orderBy(executionLogs.createdAt).limit(1),
      ctx.db.select({ id: workflowRuns.workflowId }).from(workflowRuns)
        .where(and(eq(workflowRuns.userId, user.id), eq(workflowRuns.status, 'succeeded'),
          gt(workflowRuns.finishedAt, weekStart)))
        .groupBy(workflowRuns.workflowId)
        .having(sql`count(distinct date(${workflowRuns.finishedAt} at time zone 'UTC')) > 1`),
    ]);
    // Names only, for the Home screen. Token values and workflow definitions are never included.
    const [clients, recentWorkflows] = await Promise.all([
      ctx.db.select({ name: mcpAccessTokens.name, lastUsedAt: mcpAccessTokens.lastUsedAt }).from(mcpAccessTokens)
        .where(and(eq(mcpAccessTokens.userId, user.id), isNull(mcpAccessTokens.revokedAt),
          or(isNull(mcpAccessTokens.expiresAt), gt(mcpAccessTokens.expiresAt, new Date()))))
        .orderBy(sql`${mcpAccessTokens.lastUsedAt} desc nulls last`, desc(mcpAccessTokens.createdAt)).limit(4),
      ctx.db.select({ id: workflows.id, name: workflows.name, triggerType: workflows.triggerType,
        enabled: workflows.enabled, paused: workflows.paused }).from(workflows)
        .where(eq(workflows.userId, user.id)).orderBy(desc(workflows.updatedAt)).limit(4),
    ]);
    const automations = await Promise.all(recentWorkflows.map(async ({ id, ...workflow }) => {
      const [run] = await ctx.db.select({ status: workflowRuns.status, createdAt: workflowRuns.createdAt }).from(workflowRuns)
        .where(and(eq(workflowRuns.userId, user.id), eq(workflowRuns.workflowId, id)))
        .orderBy(desc(workflowRuns.createdAt)).limit(1);
      return { ...workflow, lastRun: run ?? null };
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
    for (const server of await listCustomServers(ctx.db, user.id)) {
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
      automation, usage, backlog, firstRead: activation?.firstRead ?? null,
      integrations, activeTokens: tokens[0]?.count ?? 0,
      workflows: workflowCounts[0] ?? { active: 0, total: 0 },
      clients, automations,
    });
  });
}
