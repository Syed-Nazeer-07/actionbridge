import { and, sql, desc, eq, gt, inArray, lte } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actionApprovals, workflowRuns, workflowStepRuns, workflows } from '@actionbridge/db';
import { AppError } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';

const statuses = ['pending', 'approved', 'consumed', 'denied', 'expired'] as const;

export async function registerApprovalRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);

  app.get('/api/approvals', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const cursor = z.union([z.string().uuid(), z.literal('done')]).optional();
    const query = z.object({ q: z.string().trim().max(160).optional(), actionCursor: cursor, workflowCursor: cursor, status: z.enum([...statuses, 'all', 'history']).default('all') }).safeParse(request.query);
    if (!query.success) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Invalid approval filter or cursor.' });
    const owner = eq(actionApprovals.userId, auth.user.id);
    await ctx.db.update(actionApprovals).set({ status: 'expired' }).where(and(
      owner, inArray(actionApprovals.status, ['pending', 'approved']), lte(actionApprovals.expiresAt, new Date()),
    ));
    const { q, actionCursor, workflowCursor } = query.data;
    const history = query.data.status === 'history';
    const rows = query.data.status === 'history' || actionCursor === 'done' ? [] : await ctx.db.select().from(actionApprovals)
      .where(and(owner, q ? sql`position(lower(${q}) in lower(concat_ws(' ', ${actionApprovals.toolName}, ${actionApprovals.provider}, ${actionApprovals.summary}, ${actionApprovals.id}))) > 0` : undefined,
        actionCursor ? sql`(${actionApprovals.createdAt}, ${actionApprovals.id}) < (select created_at, id from action_approvals where id=${actionCursor} and user_id=${auth.user.id})` : undefined,
        query.data.status !== 'all' ? eq(actionApprovals.status, query.data.status) : undefined))
      .orderBy(desc(actionApprovals.createdAt), desc(actionApprovals.id)).limit(101);
    const workflowApprovals = workflowCursor !== 'done' && (history || query.data.status === 'pending' || query.data.status === 'all') ? await ctx.db.select({
      id:workflowStepRuns.id,runId:workflowRuns.id,workflowId:workflows.id,workflowName:workflows.name,
      decidedAt:workflowStepRuns.approvalDecidedAt, stepStatus:workflowStepRuns.status,
      stepId:workflowStepRuns.stepId,summary:workflowStepRuns.approvalSummary,
      argumentsPreview:workflowStepRuns.inputSnapshot,expiresAt:workflowStepRuns.approvalExpiresAt,
    }).from(workflowStepRuns)
      .innerJoin(workflowRuns,eq(workflowStepRuns.workflowRunId,workflowRuns.id))
      .innerJoin(workflows,and(eq(workflowRuns.workflowId,workflows.id),eq(workflowRuns.userId,workflows.userId)))
      .where(and(eq(workflowRuns.userId,auth.user.id),history ? sql`${workflowStepRuns.approvalDecidedAt} is not null` : eq(workflowRuns.status,'awaiting_approval'),
        q ? sql`position(lower(${q}) in lower(concat_ws(' ', ${workflows.name}, ${workflowStepRuns.stepId}, ${workflowRuns.id}, ${workflowStepRuns.approvalSummary}))) > 0` : undefined,
        workflowCursor && history ? sql`(${workflowStepRuns.approvalDecidedAt}, ${workflowStepRuns.id}) < (select s.approval_decided_at, s.id from workflow_step_runs s join workflow_runs r on r.id=s.workflow_run_id where s.id=${workflowCursor} and r.user_id=${auth.user.id})` :
        workflowCursor ? sql`(${workflowStepRuns.approvalExpiresAt}, ${workflowStepRuns.id}) > (select s.approval_expires_at, s.id from workflow_step_runs s join workflow_runs r on r.id=s.workflow_run_id where s.id=${workflowCursor} and r.user_id=${auth.user.id})` : undefined,
        history ? undefined : and(eq(workflowStepRuns.status,'awaiting_approval'),gt(workflowStepRuns.approvalExpiresAt,new Date()))))
      .orderBy(history ? desc(workflowStepRuns.approvalDecidedAt) : workflowStepRuns.approvalExpiresAt, history ? desc(workflowStepRuns.id) : workflowStepRuns.id).limit(101) : [];
    return reply.header('Cache-Control','private, no-store').send({
      approvals: rows.slice(0,100), workflowApprovals: workflowApprovals.slice(0,100),
      next: rows.length > 100 || workflowApprovals.length > 100 ? {
        actionCursor: rows.length > 100 ? rows[99]!.id : 'done',
        workflowCursor: workflowApprovals.length > 100 ? workflowApprovals[99]!.id : 'done',
      } : null,
    });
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
