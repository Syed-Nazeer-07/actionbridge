import { and, desc, eq, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { actionApprovals } from '@actionbridge/db';
import { AppError } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';

export async function registerApprovalRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);

  app.get('/api/approvals', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const query = request.query as { status?: string };

    // Mark any expired pending approvals cleanly before listing
    await ctx.db
      .update(actionApprovals)
      .set({ status: 'expired' })
      .where(
        and(
          eq(actionApprovals.userId, auth.user.id),
          eq(actionApprovals.status, 'pending'),
          lt(actionApprovals.expiresAt, new Date())
        )
      );

    const conditions = [eq(actionApprovals.userId, auth.user.id)];
    if (query.status && query.status !== 'all') {
      conditions.push(eq(actionApprovals.status, query.status as any));
    }

    const rows = await ctx.db
      .select()
      .from(actionApprovals)
      .where(and(...conditions))
      .orderBy(desc(actionApprovals.createdAt))
      .limit(100);

    return reply.send({ approvals: rows });
  });

  app.post('/api/approvals/:id/approve', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { id } = request.params as { id: string };

    const [row] = await ctx.db
      .select()
      .from(actionApprovals)
      .where(and(eq(actionApprovals.id, id), eq(actionApprovals.userId, auth.user.id)))
      .limit(1);

    if (!row) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Approval request not found.',
      });
    }

    if (row.expiresAt <= new Date()) {
      await ctx.db
        .update(actionApprovals)
        .set({ status: 'expired' })
        .where(eq(actionApprovals.id, row.id));
      throw new AppError({
        code: 'APPROVAL_INVALID',
        statusCode: 400,
        safeMessage: 'This approval request has expired.',
      });
    }

    if (row.status !== 'pending') {
      throw new AppError({
        code: 'APPROVAL_INVALID',
        statusCode: 400,
        safeMessage: `Cannot approve request in status "${row.status}".`,
      });
    }

    const [updated] = await ctx.db
      .update(actionApprovals)
      .set({ status: 'approved', decidedAt: new Date() })
      .where(and(eq(actionApprovals.id, row.id), eq(actionApprovals.status, 'pending')))
      .returning();

    return reply.send({ approval: updated });
  });

  app.post('/api/approvals/:id/deny', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { id } = request.params as { id: string };

    const [row] = await ctx.db
      .select()
      .from(actionApprovals)
      .where(and(eq(actionApprovals.id, id), eq(actionApprovals.userId, auth.user.id)))
      .limit(1);

    if (!row) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Approval request not found.',
      });
    }

    if (row.status !== 'pending' && row.status !== 'approved') {
      throw new AppError({
        code: 'APPROVAL_INVALID',
        statusCode: 400,
        safeMessage: `Cannot deny request in status "${row.status}".`,
      });
    }

    const [updated] = await ctx.db
      .update(actionApprovals)
      .set({ status: 'denied', decidedAt: new Date() })
      .where(eq(actionApprovals.id, row.id))
      .returning();

    return reply.send({ approval: updated });
  });
}
