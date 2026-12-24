import { and, eq, lte } from 'drizzle-orm';
import { workflowRuns, workflowStepRuns, type AppDatabase } from '@actionbridge/db';

// The memory API has no dispatcher. Both drivers use the same locked transition,
// with the same run-before-step lock order as a human decision.
export async function expirePendingApprovals(db: AppDatabase, now = new Date()): Promise<void> {
  const pending = and(
    eq(workflowStepRuns.status, 'awaiting_approval'),
    lte(workflowStepRuns.approvalExpiresAt, now),
  );
  const expired = await db.select({ runId: workflowRuns.id, stepId: workflowStepRuns.id })
    .from(workflowRuns)
    .innerJoin(workflowStepRuns, eq(workflowStepRuns.workflowRunId, workflowRuns.id))
    .where(and(eq(workflowRuns.status, 'awaiting_approval'), pending))
    .orderBy(workflowStepRuns.approvalExpiresAt).limit(100);

  for (const row of expired) {
    await db.transaction(async tx => {
      const [run] = await tx.select({ status: workflowRuns.status }).from(workflowRuns)
        .where(eq(workflowRuns.id, row.runId)).for('update').limit(1);
      if (run?.status !== 'awaiting_approval') return;
      const failure = { finishedAt: now, errorMessage: 'Workflow approval expired.' };
      const [step] = await tx.update(workflowStepRuns)
        .set({ ...failure, status: 'approval_expired', approvalDecidedAt: now })
        .where(and(eq(workflowStepRuns.id, row.stepId), pending))
        .returning({ id: workflowStepRuns.id });
      if (step) await tx.update(workflowRuns).set({ ...failure, status: 'failed' })
        .where(eq(workflowRuns.id, row.runId));
    });
  }
}
