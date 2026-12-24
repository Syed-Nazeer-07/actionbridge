import { and, count, eq, gt, lt, sql } from 'drizzle-orm';
import { actionApprovals, executionLogs, workflowRuns, workflows, workflowStepRuns, type AppDatabase } from '@actionbridge/db';

// These are gauges over retained records. Retries and manual reconciliation can
// change the status of an existing run, so counting HTTP responses is misleading.
async function durableMetrics(db: AppDatabase) {
  const now = new Date();
  const [tools, runs, [schedule], [actions], [steps]] = await Promise.all([
    db.select({provider: executionLogs.provider, status: executionLogs.status, total: count()})
      .from(executionLogs).groupBy(executionLogs.provider, executionLogs.status),
    db.select({status: workflowRuns.status, total: count(),
      oldest: sql<number>`extract(epoch from min(${workflowRuns.createdAt}))`.mapWith(Number),
    }).from(workflowRuns).groupBy(workflowRuns.status),
    db.select({due: sql<number>`extract(epoch from min(${workflows.nextRunAt}))`.mapWith(Number)})
      .from(workflows).where(and(eq(workflows.enabled,true), eq(workflows.paused,false),
        eq(workflows.triggerType,'schedule'),lt(workflows.nextRunAt,now))),
    db.select({total:count()}).from(actionApprovals)
      .where(and(eq(actionApprovals.status,'pending'),gt(actionApprovals.expiresAt,now))),
    db.select({total:count()}).from(workflowStepRuns)
      .where(and(eq(workflowStepRuns.status,'awaiting_approval'),gt(workflowStepRuns.approvalExpiresAt,now))),
  ]);
  const age = (epoch?: number) => epoch ? Math.max(0, Math.floor(now.getTime()/1000 - epoch)) : 0;
  const label = (value: string | null) => value && /^[a-z0-9_-]{1,48}$/.test(value) ? value : 'unknown';
  const queued = runs.filter(r => ['queued','retrying'].includes(r.status));
  return [
    '# TYPE actionbridge_tool_records gauge',
    ...tools.map(t => `actionbridge_tool_records{provider="${label(t.provider)}",status="${label(t.status)}"} ${t.total}`),
    '# TYPE actionbridge_workflow_runs gauge',
    ...runs.map(r => `actionbridge_workflow_runs{status="${label(r.status)}"} ${r.total}`),
    '# TYPE actionbridge_oldest_queued_seconds gauge',
    `actionbridge_oldest_queued_seconds ${Math.max(0,...queued.map(r=>age(r.oldest)))}`,
    '# TYPE actionbridge_schedule_delay_seconds gauge',
    `actionbridge_schedule_delay_seconds ${age(schedule?.due)}`,
    '# TYPE actionbridge_pending_approvals gauge',
    `actionbridge_pending_approvals ${(actions?.total ?? 0) + (steps?.total ?? 0)}`,
  ].join('\n') + '\n';
}

export class MetricsCollector {
  private httpRequests = new Map<string, number>();
  private snapshot?: Promise<string>;
  private refreshAfter = 0;

  async render(db: AppDatabase): Promise<string> {
    if (!this.snapshot || Date.now() >= this.refreshAfter) {
      this.refreshAfter = Date.now() + 15000;
      this.snapshot = durableMetrics(db).catch(() => 'actionbridge_metrics_read_error 1\n');
    }
    return this.renderPrometheus() + await this.snapshot;
  }

  incHttp(method: string, route: string, statusCode: number): void {
    const key = `${method}|${route}|${statusCode}`;
    this.httpRequests.set(key, (this.httpRequests.get(key) ?? 0) + 1);
  }

  renderPrometheus(): string {
    const lines: string[] = [
      '# HELP actionbridge_http_requests_total Total HTTP requests handled by ActionBridge API',
      '# TYPE actionbridge_http_requests_total counter',
    ];

    for (const [key, count] of this.httpRequests.entries()) {
      const [method, route, status] = key.split('|');
      lines.push(
        `actionbridge_http_requests_total{method="${method}",route="${route}",status="${status}"} ${count}`
      );
    }

    return `${lines.join('\n')}\n`;
  }
}
