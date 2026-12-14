import { and, desc, eq, ilike, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { executionLogs } from '@actionbridge/db';
import { requireSession } from '../auth.js';
import type { ApiContext } from '../context.js';

export async function registerActivityRoutes(app: FastifyInstance, ctx: ApiContext) {
  app.get('/api/activity', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const query = request.query as {
      provider?: string;
      status?: string;
      source?: string;
      toolName?: string;
      view?: 'summary';
      q?: string;
      limit?: string;
      offset?: string;
    };

    const conditions = [eq(executionLogs.userId, auth.user.id)];

    if (query.provider && query.provider !== 'all') {
      conditions.push(eq(executionLogs.provider, query.provider as any));
    }
    if (query.status && query.status !== 'all') {
      conditions.push(eq(executionLogs.status, query.status as any));
    }
    if (query.source && query.source !== 'all') {
      conditions.push(eq(executionLogs.source, query.source as any));
    }
    if (query.toolName && query.toolName.trim()) {
      conditions.push(eq(executionLogs.toolName, query.toolName.trim()));
    }
    if (query.q && query.q.trim()) {
      const pattern = `%${query.q.trim()}%`;
      conditions.push(
        or(
          ilike(executionLogs.toolName, pattern),
          ilike(executionLogs.safeErrorMessage, pattern),
          ilike(executionLogs.correlationId, pattern)
        )!
      );
    }

    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 50)));
    const offset = Math.max(0, Number(query.offset ?? 0));

    const rows = await ctx.db
      .select({
        id: executionLogs.id,
        source: executionLogs.source,
        endpointId: executionLogs.endpointId,
        workflowRunId: executionLogs.workflowRunId,
        provider: executionLogs.provider,
        toolName: executionLogs.toolName,
        actionType: executionLogs.actionType,
        status: executionLogs.status,
        durationMs: executionLogs.durationMs,
        ...(query.view !== 'summary' && {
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
      .where(and(...conditions))
      .orderBy(desc(executionLogs.createdAt))
      .limit(limit)
      .offset(offset);

    return reply.send({ logs: rows, limit, offset });
  });
}
