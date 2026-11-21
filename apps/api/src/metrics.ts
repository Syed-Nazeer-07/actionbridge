export class MetricsCollector {
  private httpRequests = new Map<string, number>();
  private toolExecutions = new Map<string, number>();
  private workflowRuns = new Map<string, number>();

  incHttp(method: string, route: string, statusCode: number): void {
    const key = `${method}|${route}|${statusCode}`;
    this.httpRequests.set(key, (this.httpRequests.get(key) ?? 0) + 1);
  }

  incTool(provider: string, status: string): void {
    const key = `${provider}|${status}`;
    this.toolExecutions.set(key, (this.toolExecutions.get(key) ?? 0) + 1);
  }

  incWorkflowRun(status: string): void {
    this.workflowRuns.set(status, (this.workflowRuns.get(status) ?? 0) + 1);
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

    lines.push(
      '# HELP actionbridge_tool_executions_total Total tool executions by provider and status',
      '# TYPE actionbridge_tool_executions_total counter'
    );
    for (const [key, count] of this.toolExecutions.entries()) {
      const [provider, status] = key.split('|');
      lines.push(
        `actionbridge_tool_executions_total{provider="${provider}",status="${status}"} ${count}`
      );
    }

    lines.push(
      '# HELP actionbridge_workflow_runs_total Total workflow runs by status',
      '# TYPE actionbridge_workflow_runs_total counter'
    );
    for (const [status, count] of this.workflowRuns.entries()) {
      lines.push(`actionbridge_workflow_runs_total{status="${status}"} ${count}`);
    }

    return `${lines.join('\n')}\n`;
  }
}
