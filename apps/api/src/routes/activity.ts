import { and, desc, eq, ilike, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { executionLogs, mcpAccessTokens } from '@actionbridge/db';
import { AppError } from '@actionbridge/shared';
import { z } from 'zod';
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
      agentId?: string;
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
    if (query.agentId && query.agentId !== 'all') {
      if (!z.string().uuid().safeParse(query.agentId).success) {
        throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid agent credential filter.'});
      }
      conditions.push(eq(mcpAccessTokens.id,query.agentId));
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
          ilike(executionLogs.errorCode, pattern),
          ilike(mcpAccessTokens.name, pattern),
          ilike(executionLogs.correlationId, pattern)
        )!
      );
    }

    const pagination = z.object({limit:z.coerce.number().int().min(1).max(100).default(50),offset:z.coerce.number().int().min(0).max(10000).default(0)}).safeParse({limit:query.limit,offset:query.offset});
    if (!pagination.success) throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid activity pagination.'});
    const {limit,offset}=pagination.data;

    const rows = await ctx.db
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
      .leftJoin(mcpAccessTokens,and(eq(mcpAccessTokens.id,executionLogs.mcpTokenId),eq(mcpAccessTokens.userId,executionLogs.userId)))
      .where(and(...conditions))
      .orderBy(desc(executionLogs.createdAt),desc(executionLogs.id))
      .limit(limit)
      .offset(offset);

    // Reuse credential identities, not token prefixes or secrets. Revoked
    // credentials remain available for historical activity filtering.
    const agents = await ctx.db.select({id:mcpAccessTokens.id,name:mcpAccessTokens.name,revokedAt:mcpAccessTokens.revokedAt})
      .from(mcpAccessTokens).where(eq(mcpAccessTokens.userId,auth.user.id)).orderBy(desc(mcpAccessTokens.createdAt)).limit(200);

    return reply.header('Cache-Control','no-store').send({ logs: rows, agents, limit, offset });
  });
}
