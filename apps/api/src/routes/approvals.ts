import { and, desc, eq, gt, inArray, lte } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actionApprovals } from '@actionbridge/db';
import { AppError } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';

const statuses = ['pending', 'approved', 'consumed', 'denied', 'expired'] as const;

export async function registerApprovalRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);

  app.get('/api/approvals', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const query = z.object({ status: z.enum([...statuses, 'all']).default('all') }).safeParse(request.query);
    if (!query.success) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Invalid approval status filter.' });
    const owner = eq(actionApprovals.userId, auth.user.id);
    await ctx.db.update(actionApprovals).set({ status: 'expired' }).where(and(
      owner, inArray(actionApprovals.status, ['pending', 'approved']), lte(actionApprovals.expiresAt, new Date()),
    ));
    const rows = await ctx.db.select().from(actionApprovals)
      .where(and(owner, query.data.status !== 'all' ? eq(actionApprovals.status, query.data.status) : undefined))
      .orderBy(desc(actionApprovals.createdAt)).limit(100);
    return reply.send({ approvals: rows });
  });

  for (const decision of ['approve', 'deny'] as const) {
    app.post('/api/approvals/:id/' + decision, async (request, reply) => {
      const auth = await requireSession(request, ctx.db);
      verifyCsrfRequest(request, auth.session, allowedOrigins);
      const params = z.object({ id: z.uuid() }).safeParse(request.params);
      if (!params.success) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Invalid approval identifier.' });
      const owner = and(eq(actionApprovals.id, params.data.id), eq(actionApprovals.userId, auth.user.id));
      const now = new Date();
      // Conditional transition is atomic with consumption and concurrent decisions.
      const [updated] = await ctx.db.update(actionApprovals).set({
        status: decision === 'approve' ? 'approved' : 'denied', decidedAt: now,
      }).where(and(owner, decision === 'approve' ? eq(actionApprovals.status, 'pending') :
        inArray(actionApprovals.status, ['pending', 'approved']), gt(actionApprovals.expiresAt, now))).returning();
      if (updated) return reply.send({ approval: updated });
      await ctx.db.update(actionApprovals).set({ status: 'expired' }).where(and(
        owner, inArray(actionApprovals.status, ['pending', 'approved']), lte(actionApprovals.expiresAt, now),
      ));
      const [row] = await ctx.db.select({ status: actionApprovals.status }).from(actionApprovals).where(owner).limit(1);
      if (!row) throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Approval request not found.' });
      throw new AppError({ code: 'APPROVAL_INVALID', statusCode: 400, safeMessage: 'Cannot ' + decision + ' request in status "' + row.status + '".' });
    });
  }
}
