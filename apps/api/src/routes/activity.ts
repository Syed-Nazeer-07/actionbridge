import { and, desc, eq, gte, ilike, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  actionApprovals,
  executionLogs,
  mcpAccessTokens,
  providerConnections,
  toolPolicies,
  workflows,
  workflowRuns,
} from '@actionbridge/db';
import { AppError } from '@actionbridge/shared';
import {
  buildApprovalTimeline,
  buildUtcDaySeries,
  computeLatencyPercentiles,
  diagnoseExecutionFailure,
  evaluatePermissionSummary,
  safeRedactedSummary,
  serializeActivityCsv,
} from '../activity-analytics.js';
import { requireSession } from '../auth.js';
import type { ApiContext } from '../context.js';

const MAX_ANALYTICS_ROWS = 5000;
const MAX_EXPORT_ROWS = 2000;

interface RawActivityQuery {
  provider?: string;
  status?: string;
  source?: string;
  toolName?: string;
  agentId?: string;
  actionType?: string;
  from?: string;
  to?: string;
  minDurationMs?: string;
  hasError?: string;
  days?: string;
  view?: 'summary';
  format?: string;
  q?: string;
  limit?: string;
  offset?: string;
}

function parseIsoBoundary(raw: string | undefined, endOfDayIfDateOnly: boolean): Date | undefined {
  if (!raw || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  const normalized =
    endOfDayIfDateOnly && /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
      ? `${trimmed}T23:59:59.999Z`
      : /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
        ? `${trimmed}T00:00:00.000Z`
        : trimmed;
  const date = new Date(normalized);
  if (!Number.isFinite(date.getTime())) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      safeMessage: 'Invalid activity date filter.',
    });
  }
  return date;
}

function parseActivityFilters(query: RawActivityQuery, userId: string): {
  conditions: SQL[];
  fromDate?: Date;
  toDate?: Date;
} {
  const conditions: SQL[] = [eq(executionLogs.userId, userId)];

  if (query.provider && query.provider !== 'all') {
    conditions.push(eq(executionLogs.provider, query.provider as any));
  }
  if (query.status && query.status !== 'all') {
    if (!['success', 'failed', 'denied', 'approval_required', 'rate_limited'].includes(query.status)) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Invalid activity status filter.',
      });
    }
    conditions.push(eq(executionLogs.status, query.status as any));
  }
  if (query.source && query.source !== 'all') {
    if (!['mcp', 'explorer', 'workflow'].includes(query.source)) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Invalid activity source filter.',
      });
    }
    conditions.push(eq(executionLogs.source, query.source as any));
  }
  if (query.actionType && query.actionType !== 'all') {
    if (!['read', 'write', 'destructive'].includes(query.actionType)) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Invalid activity action type filter.',
      });
    }
    conditions.push(eq(executionLogs.actionType, query.actionType as any));
  }
  if (query.agentId && query.agentId !== 'all') {
    if (!z.string().uuid().safeParse(query.agentId).success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Invalid agent credential filter.',
      });
    }
    conditions.push(eq(mcpAccessTokens.id, query.agentId));
  }
  if (query.toolName && query.toolName.trim()) {
    conditions.push(eq(executionLogs.toolName, query.toolName.trim()));
  }

  const fromDate = parseIsoBoundary(query.from, false);
  const toDate = parseIsoBoundary(query.to, true);
  if (fromDate && toDate && fromDate > toDate) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      safeMessage: 'Start date must be before or equal to end date.',
    });
  }
  if (fromDate) conditions.push(gte(executionLogs.createdAt, fromDate));
  if (toDate) conditions.push(lte(executionLogs.createdAt, toDate));

  if (query.minDurationMs !== undefined && query.minDurationMs.trim() !== '') {
    const parsedDuration = z.coerce
      .number()
      .int()
      .min(0)
      .max(3_600_000)
      .safeParse(query.minDurationMs.trim());
    if (!parsedDuration.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Minimum duration must be a non-negative integer.',
      });
    }
    conditions.push(gte(executionLogs.durationMs, parsedDuration.data));
  }

  if (query.hasError === 'true') {
    conditions.push(ne(executionLogs.status, 'success'));
  }

  if (query.q && query.q.trim()) {
    const pattern = `%${query.q.trim()}%`;
    conditions.push(
      or(
        ilike(executionLogs.toolName, pattern),
        ilike(executionLogs.provider, pattern),
        ilike(executionLogs.safeErrorMessage, pattern),
        ilike(executionLogs.errorCode, pattern),
        ilike(mcpAccessTokens.name, pattern),
        ilike(executionLogs.correlationId, pattern)
      )!
    );
  }

  return { conditions, fromDate, toDate };
}

export async function registerActivityRoutes(app: FastifyInstance, ctx: ApiContext) {
  app.get('/api/activity/analytics', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const query = request.query as RawActivityQuery;
    const { conditions, fromDate, toDate } = parseActivityFilters(query, auth.user.id);

    const daysParsed = z.coerce.number().int().min(1).max(90).default(14).safeParse(query.days);
    if (!daysParsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Analytics window must be between 1 and 90 days.',
      });
    }

    const now = new Date();
    const trendEnd = toDate ?? now;
    const defaultStart = new Date(
      Date.UTC(
        trendEnd.getUTCFullYear(),
        trendEnd.getUTCMonth(),
        trendEnd.getUTCDate() - (daysParsed.data - 1)
      )
    );
    const trendStart = fromDate ?? defaultStart;

    const workflowConditions: SQL[] = [
      eq(workflowRuns.userId, auth.user.id),
      gte(workflowRuns.createdAt, trendStart),
      lte(workflowRuns.createdAt, trendEnd),
    ];

    const [logRows, runRows] = await Promise.all([
      ctx.db
        .select({
          provider: executionLogs.provider,
          source: executionLogs.source,
          agentId: mcpAccessTokens.id,
          agentName: mcpAccessTokens.name,
          agentRevokedAt: mcpAccessTokens.revokedAt,
          status: executionLogs.status,
          durationMs: executionLogs.durationMs,
          createdAt: executionLogs.createdAt,
        })
        .from(executionLogs)
        .leftJoin(
          mcpAccessTokens,
          and(
            eq(mcpAccessTokens.id, executionLogs.mcpTokenId),
            eq(mcpAccessTokens.userId, executionLogs.userId)
          )
        )
        .where(and(...conditions))
        .orderBy(desc(executionLogs.createdAt), desc(executionLogs.id))
        .limit(MAX_ANALYTICS_ROWS + 1),
      ctx.db
        .select({
          status: workflowRuns.status,
          createdAt: workflowRuns.createdAt,
        })
        .from(workflowRuns)
        .where(and(...workflowConditions))
        .orderBy(desc(workflowRuns.createdAt))
        .limit(MAX_ANALYTICS_ROWS),
    ]);

    const truncated = logRows.length > MAX_ANALYTICS_ROWS;
    const sample = truncated ? logRows.slice(0, MAX_ANALYTICS_ROWS) : logRows;

    let succeeded = 0;
    let failed = 0;
    let rejected = 0;
    let approvalRequired = 0;
    let rateLimited = 0;
    const durations: number[] = [];

    const byProvider = new Map<
      string,
      { total: number; succeeded: number; failed: number; rejected: number; durationSum: number }
    >();
    const byClient = new Map<
      string,
      {
        key: string;
        label: string;
        source: string;
        agentId: string | null;
        revoked: boolean;
        total: number;
        succeeded: number;
        failed: number;
        rejected: number;
        durationSum: number;
      }
    >();

    const trendDates = buildUtcDaySeries(trendStart, trendEnd);
    const execTrendMap = new Map(
      trendDates.map((date) => [
        date,
        {
          date,
          total: 0,
          succeeded: 0,
          failed: 0,
          rejected: 0,
          approvalRequired: 0,
          durationSum: 0,
        },
      ])
    );

    for (const row of sample) {
      durations.push(row.durationMs);
      if (row.status === 'success') succeeded += 1;
      else if (row.status === 'failed') failed += 1;
      else if (row.status === 'denied') rejected += 1;
      else if (row.status === 'approval_required') approvalRequired += 1;
      else if (row.status === 'rate_limited') rateLimited += 1;

      const provAgg = byProvider.get(row.provider) ?? {
        total: 0,
        succeeded: 0,
        failed: 0,
        rejected: 0,
        durationSum: 0,
      };
      provAgg.total += 1;
      provAgg.durationSum += row.durationMs;
      if (row.status === 'success') provAgg.succeeded += 1;
      else if (row.status === 'failed') provAgg.failed += 1;
      else if (row.status === 'denied') provAgg.rejected += 1;
      byProvider.set(row.provider, provAgg);

      const clientKey =
        row.source === 'mcp'
          ? row.agentId
            ? `agent:${row.agentId}`
            : 'source:mcp-unknown'
          : `source:${row.source}`;
      const clientLabel =
        row.source === 'mcp'
          ? (row.agentName ?? 'AI client token')
          : row.source === 'workflow'
            ? 'Automations'
            : 'Tool Explorer';
      const clientAgg = byClient.get(clientKey) ?? {
        key: clientKey,
        label: clientLabel,
        source: row.source,
        agentId: row.agentId ?? null,
        revoked: Boolean(row.agentRevokedAt),
        total: 0,
        succeeded: 0,
        failed: 0,
        rejected: 0,
        durationSum: 0,
      };
      clientAgg.total += 1;
      clientAgg.durationSum += row.durationMs;
      if (row.status === 'success') clientAgg.succeeded += 1;
      else if (row.status === 'failed') clientAgg.failed += 1;
      else if (row.status === 'denied') clientAgg.rejected += 1;
      byClient.set(clientKey, clientAgg);

      const dayKey = row.createdAt.toISOString().slice(0, 10);
      const dayBucket = execTrendMap.get(dayKey);
      if (dayBucket) {
        dayBucket.total += 1;
        dayBucket.durationSum += row.durationMs;
        if (row.status === 'success') dayBucket.succeeded += 1;
        else if (row.status === 'failed') dayBucket.failed += 1;
        else if (row.status === 'denied') dayBucket.rejected += 1;
        else if (row.status === 'approval_required') dayBucket.approvalRequired += 1;
      }
    }

    const totalExecutions = sample.length;
    const latency = computeLatencyPercentiles(durations);

    const topIntegrations = Array.from(byProvider.entries())
      .map(([provider, item]) => ({
        provider,
        total: item.total,
        succeeded: item.succeeded,
        failed: item.failed,
        rejected: item.rejected,
        avgMs: Math.round(item.durationSum / item.total),
      }))
      .sort((a, b) => b.total - a.total || a.provider.localeCompare(b.provider))
      .slice(0, 8);

    const topClients = Array.from(byClient.values())
      .map(({ durationSum, ...rest }) => ({
        ...rest,
        avgMs: Math.round(durationSum / rest.total),
      }))
      .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label))
      .slice(0, 8);

    const executionTrends = Array.from(execTrendMap.values()).map(({ durationSum, ...rest }) => ({
      ...rest,
      avgMs: rest.total > 0 ? Math.round(durationSum / rest.total) : null,
    }));

    const autoTrendMap = new Map(
      trendDates.map((date) => [
        date,
        { date, total: 0, succeeded: 0, failed: 0, awaitingApproval: 0, needsReview: 0 },
      ])
    );
    let succeededRuns = 0;
    let failedRuns = 0;
    let awaitingApprovalRuns = 0;
    let needsReviewRuns = 0;

    for (const run of runRows) {
      if (run.status === 'succeeded') succeededRuns += 1;
      else if (run.status === 'failed') failedRuns += 1;
      else if (run.status === 'awaiting_approval') awaitingApprovalRuns += 1;
      else if (run.status === 'needs_review') needsReviewRuns += 1;

      const dayKey = run.createdAt.toISOString().slice(0, 10);
      const bucket = autoTrendMap.get(dayKey);
      if (bucket) {
        bucket.total += 1;
        if (run.status === 'succeeded') bucket.succeeded += 1;
        else if (run.status === 'failed') bucket.failed += 1;
        else if (run.status === 'awaiting_approval') bucket.awaitingApproval += 1;
        else if (run.status === 'needs_review') bucket.needsReview += 1;
      }
    }

    return reply.header('Cache-Control', 'no-store').send({
      summary: {
        totalExecutions,
        succeeded,
        failed,
        rejected,
        approvalRequired,
        rateLimited,
        successRate: totalExecutions > 0 ? Math.round((succeeded / totalExecutions) * 100) : null,
        latency,
      },
      topIntegrations,
      topClients,
      executionTrends,
      automationSummary: {
        totalRuns: runRows.length,
        succeededRuns,
        failedRuns,
        awaitingApprovalRuns,
        needsReviewRuns,
      },
      automationTrends: Array.from(autoTrendMap.values()),
      truncated,
    });
  });

  app.get('/api/activity/export', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const query = request.query as RawActivityQuery;
    const format = query.format === 'csv' ? 'csv' : query.format === 'json' || !query.format ? 'json' : null;
    if (!format) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Export format must be json or csv.',
      });
    }

    const { conditions } = parseActivityFilters(query, auth.user.id);
    const [rows, countRows] = await Promise.all([
      ctx.db
        .select({
          id: executionLogs.id,
          source: executionLogs.source,
          agentId: mcpAccessTokens.id,
          agentName: mcpAccessTokens.name,
          workflowRunId: executionLogs.workflowRunId,
          provider: executionLogs.provider,
          toolName: executionLogs.toolName,
          actionType: executionLogs.actionType,
          status: executionLogs.status,
          durationMs: executionLogs.durationMs,
          requestSummary: executionLogs.requestSummary,
          responseSummary: executionLogs.responseSummary,
          errorCode: executionLogs.errorCode,
          safeErrorMessage: executionLogs.safeErrorMessage,
          approvalId: executionLogs.approvalId,
          correlationId: executionLogs.correlationId,
          createdAt: executionLogs.createdAt,
        })
        .from(executionLogs)
        .leftJoin(
          mcpAccessTokens,
          and(
            eq(mcpAccessTokens.id, executionLogs.mcpTokenId),
            eq(mcpAccessTokens.userId, executionLogs.userId)
          )
        )
        .where(and(...conditions))
        .orderBy(desc(executionLogs.createdAt), desc(executionLogs.id))
        .limit(MAX_EXPORT_ROWS + 1),
      ctx.db
        .select({ count: sql<number>`count(*)::int` })
        .from(executionLogs)
        .leftJoin(
          mcpAccessTokens,
          and(
            eq(mcpAccessTokens.id, executionLogs.mcpTokenId),
            eq(mcpAccessTokens.userId, executionLogs.userId)
          )
        )
        .where(and(...conditions)),
    ]);

    const truncated = rows.length > MAX_EXPORT_ROWS;
    const exportRows = (truncated ? rows.slice(0, MAX_EXPORT_ROWS) : rows).map((r) => ({
      ...r,
      requestSummary: safeRedactedSummary(r.requestSummary) ?? {},
      responseSummary: safeRedactedSummary(r.responseSummary),
    }));
    const totalMatching = Number(countRows[0]?.count ?? exportRows.length);

    if (format === 'csv') {
      const csv = serializeActivityCsv(exportRows);
      return reply
        .header('Cache-Control', 'no-store')
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename="actionbridge-activity-export.csv"')
        .header('X-ActionBridge-Truncated', truncated ? 'true' : 'false')
        .send(csv);
    }

    return reply
      .header('Cache-Control', 'no-store')
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="actionbridge-activity-export.json"')
      .send({
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        totalMatching,
        exportedCount: exportRows.length,
        truncated,
        events: exportRows.map((row) => ({
          ...row,
          createdAt: row.createdAt.toISOString(),
        })),
      });
  });

  app.get('/api/activity/:id', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const params = z.object({ id: z.uuid() }).safeParse(request.params);
    if (!params.success) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Execution record not found.',
      });
    }

    const [row] = await ctx.db
      .select({
        id: executionLogs.id,
        source: executionLogs.source,
        endpointId: executionLogs.endpointId,
        agentId: mcpAccessTokens.id,
        agentName: mcpAccessTokens.name,
        agentRevokedAt: mcpAccessTokens.revokedAt,
        agentScopes: mcpAccessTokens.scopes,
        workflowRunId: executionLogs.workflowRunId,
        provider: executionLogs.provider,
        toolName: executionLogs.toolName,
        actionType: executionLogs.actionType,
        status: executionLogs.status,
        durationMs: executionLogs.durationMs,
        requestSummary: executionLogs.requestSummary,
        responseSummary: executionLogs.responseSummary,
        errorCode: executionLogs.errorCode,
        safeErrorMessage: executionLogs.safeErrorMessage,
        approvalId: executionLogs.approvalId,
        correlationId: executionLogs.correlationId,
        createdAt: executionLogs.createdAt,
      })
      .from(executionLogs)
      .leftJoin(
        mcpAccessTokens,
        and(
          eq(mcpAccessTokens.id, executionLogs.mcpTokenId),
          eq(mcpAccessTokens.userId, executionLogs.userId)
        )
      )
      .where(and(eq(executionLogs.id, params.data.id), eq(executionLogs.userId, auth.user.id)))
      .limit(1);

    if (!row) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Execution record not found.',
      });
    }

    const [connRows, policyRows, approvalRows, runRows] = await Promise.all([
      ctx.db
        .select({
          status: providerConnections.status,
          authMethod: providerConnections.authMethod,
          externalAccountName: providerConnections.externalAccountName,
          externalAccountEmail: providerConnections.externalAccountEmail,
        })
        .from(providerConnections)
        .where(
          and(
            eq(providerConnections.userId, auth.user.id),
            eq(providerConnections.provider, row.provider)
          )
        )
        .limit(1),
      row.endpointId
        ? ctx.db
            .select({
              enabled: toolPolicies.enabled,
              requireApproval: toolPolicies.requireApproval,
            })
            .from(toolPolicies)
            .where(
              and(
                eq(toolPolicies.userId, auth.user.id),
                eq(toolPolicies.endpointId, row.endpointId),
                eq(toolPolicies.toolName, row.toolName)
              )
            )
            .limit(1)
        : Promise.resolve([]),
      row.approvalId
        ? ctx.db
            .select({
              id: actionApprovals.id,
              status: actionApprovals.status,
              summary: actionApprovals.summary,
              riskLevel: actionApprovals.riskLevel,
              createdAt: actionApprovals.createdAt,
              decidedAt: actionApprovals.decidedAt,
              consumedAt: actionApprovals.consumedAt,
              expiresAt: actionApprovals.expiresAt,
            })
            .from(actionApprovals)
            .where(
              and(
                eq(actionApprovals.id, row.approvalId),
                eq(actionApprovals.userId, auth.user.id)
              )
            )
            .limit(1)
        : Promise.resolve([]),
      row.workflowRunId
        ? ctx.db
            .select({
              runId: workflowRuns.id,
              workflowId: workflowRuns.workflowId,
              workflowName: workflows.name,
              status: workflowRuns.status,
              triggerSource: workflowRuns.triggerSource,
            })
            .from(workflowRuns)
            .leftJoin(
              workflows,
              and(eq(workflows.id, workflowRuns.workflowId), eq(workflows.userId, workflowRuns.userId))
            )
            .where(
              and(
                eq(workflowRuns.id, row.workflowRunId),
                eq(workflowRuns.userId, auth.user.id)
              )
            )
            .limit(1)
        : Promise.resolve([]),
    ]);

    const conn = connRows[0] ?? null;
    const policy = policyRows[0] ?? null;
    const approval = approvalRows[0] ?? null;
    const wfRun = runRows[0] ?? null;

    return reply.header('Cache-Control', 'no-store').send({
      execution: {
        id: row.id,
        source: row.source,
        endpointId: row.endpointId,
        provider: row.provider,
        toolName: row.toolName,
        actionType: row.actionType,
        status: row.status,
        durationMs: row.durationMs,
        errorCode: row.errorCode,
        safeErrorMessage: row.safeErrorMessage,
        correlationId: row.correlationId,
        createdAt: row.createdAt,
        requestSummary: safeRedactedSummary(row.requestSummary) ?? {},
        responseSummary: safeRedactedSummary(row.responseSummary),
        account: conn
          ? {
              status: conn.status,
              authMethod: conn.authMethod,
              name: conn.externalAccountName ?? conn.externalAccountEmail ?? null,
              email: conn.externalAccountEmail ?? null,
            }
          : null,
        client:
          row.source === 'mcp'
            ? {
                agentId: row.agentId ?? null,
                name: row.agentName ?? 'AI client token',
                revoked: Boolean(row.agentRevokedAt),
                scopes: row.agentScopes ?? [],
              }
            : null,
        permissionEvaluation: evaluatePermissionSummary(row, policy),
        approvalHistory: approval ? buildApprovalTimeline(approval) : null,
        workflowContext: wfRun
          ? {
              workflowId: wfRun.workflowId,
              workflowName: wfRun.workflowName ?? 'Workflow',
              runId: wfRun.runId,
              runStatus: wfRun.status,
              triggerSource: wfRun.triggerSource,
              href: `/workflows?workflow=${wfRun.workflowId}&run=${wfRun.runId}`,
            }
          : null,
        failure: diagnoseExecutionFailure(row),
      },
    });
  });

  app.get('/api/activity', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const query = request.query as RawActivityQuery;
    const { conditions } = parseActivityFilters(query, auth.user.id);

    const pagination = z
      .object({
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).max(10000).default(0),
      })
      .safeParse({ limit: query.limit, offset: query.offset });
    if (!pagination.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Invalid activity pagination.',
      });
    }
    const { limit, offset } = pagination.data;

    const isSummary = query.view === 'summary';
    const logsQuery = ctx.db
      .select({
        id: executionLogs.id,
        source: executionLogs.source,
        endpointId: executionLogs.endpointId,
        agentId: mcpAccessTokens.id,
        agentName: mcpAccessTokens.name,
        workflowRunId: executionLogs.workflowRunId,
        provider: executionLogs.provider,
        toolName: executionLogs.toolName,
        actionType: executionLogs.actionType,
        status: executionLogs.status,
        durationMs: executionLogs.durationMs,
        ...(!isSummary && {
          requestSummary: executionLogs.requestSummary,
          responseSummary: executionLogs.responseSummary,
        }),
        errorCode: executionLogs.errorCode,
        safeErrorMessage: executionLogs.safeErrorMessage,
        approvalId: executionLogs.approvalId,
        correlationId: executionLogs.correlationId,
        createdAt: executionLogs.createdAt,
      })
      .from(executionLogs)
      .leftJoin(
        mcpAccessTokens,
        and(
          eq(mcpAccessTokens.id, executionLogs.mcpTokenId),
          eq(mcpAccessTokens.userId, executionLogs.userId)
        )
      )
      .where(and(...conditions))
      .orderBy(desc(executionLogs.createdAt), desc(executionLogs.id))
      .limit(limit)
      .offset(offset);

    if (isSummary) {
      const rows = await logsQuery;
      return reply.header('Cache-Control', 'no-store').send({
        logs: rows,
        agents: [],
        limit,
        offset,
      });
    }

    // Reuse credential identities, not token prefixes or secrets. Revoked
    // credentials remain available for historical activity filtering.
    const [rows, agents, countRows, connRows] = await Promise.all([
      logsQuery,
      ctx.db
        .select({
          id: mcpAccessTokens.id,
          name: mcpAccessTokens.name,
          revokedAt: mcpAccessTokens.revokedAt,
        })
        .from(mcpAccessTokens)
        .where(eq(mcpAccessTokens.userId, auth.user.id))
        .orderBy(desc(mcpAccessTokens.createdAt))
        .limit(200),
      ctx.db
        .select({ count: sql<number>`count(*)::int` })
        .from(executionLogs)
        .leftJoin(
          mcpAccessTokens,
          and(
            eq(mcpAccessTokens.id, executionLogs.mcpTokenId),
            eq(mcpAccessTokens.userId, executionLogs.userId)
          )
        )
        .where(and(...conditions)),
      ctx.db
        .select({
          provider: providerConnections.provider,
          externalAccountName: providerConnections.externalAccountName,
          externalAccountEmail: providerConnections.externalAccountEmail,
        })
        .from(providerConnections)
        .where(eq(providerConnections.userId, auth.user.id)),
    ]);

    const accountByProvider = new Map(
      connRows.map((c) => [c.provider, c.externalAccountName ?? c.externalAccountEmail ?? null])
    );

    const enriched = rows.map((row) => ({
      ...row,
      requestSummary: safeRedactedSummary(row.requestSummary) ?? {},
      responseSummary: safeRedactedSummary(row.responseSummary),
      accountName: accountByProvider.get(row.provider) ?? null,
      permissionDecision: evaluatePermissionSummary(row).decision,
    }));

    return reply.header('Cache-Control', 'no-store').send({
      logs: enriched,
      agents,
      limit,
      offset,
      total: Number(countRows[0]?.count ?? enriched.length),
    });
  });
}
