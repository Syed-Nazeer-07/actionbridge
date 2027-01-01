import type { AppDatabase, DatabaseHandle } from '@actionbridge/db';
import type { ToolExecutionEngine } from '@actionbridge/mcp-server';
import type { ProviderRegistry, TokenManager } from '@actionbridge/providers';
import type { KeyringConfig } from '@actionbridge/shared';
import type { WorkflowEngine } from '@actionbridge/workflows';
import type { MetricsCollector } from './metrics.js';
import type { AttemptLimit } from './attempt-limit.js';

export interface QueueCheckResult {
  driver: 'redis' | 'memory';
  ok: boolean;
  latencyMs?: number;
  error?: string;
}

export interface WorkerHealthDetail {
  status: 'local' | 'healthy' | 'delayed' | 'offline';
  ok: boolean;
  lastHeartbeatAt: string | null;
  lastDispatchAt: string | null;
  lastScheduleAt: string | null;
  heartbeatAgeMs: number | null;
  restarts: number;
}

export interface ApiContext {
  dbHandle: DatabaseHandle;
  db: AppDatabase;
  registry: ProviderRegistry;
  keyring: KeyringConfig;
  tokenManager: TokenManager;
  toolEngine: ToolExecutionEngine;
  workflowEngine: WorkflowEngine;
  metrics: MetricsCollector;
  /** New accounts per hour, however they are created. */
  signups: AttemptLimit;
  fetchImpl: typeof fetch;
  /** Set only by tests; unset means the guarded public-HTTPS fetch. */
  remoteFetch?: typeof fetch;
  env: NodeJS.ProcessEnv;
  startedAtMs: number;
  getApiBaseUrl: () => string;
  getAppBaseUrl: () => string;
  dispatchWorkflowRun: (params: {
    runId: string;
    workflowId: string;
    userId: string;
    dispatchGeneration?: number;
    maxAttempts?: number;
    backoffMs?: number;
  }) => Promise<void>;
  automationHealth: () => Promise<'local' | 'healthy' | 'offline' | 'delayed'>;
  checkWorkerHealth: () => Promise<WorkerHealthDetail>;
  checkQueueHealth: () => Promise<QueueCheckResult>;
}
