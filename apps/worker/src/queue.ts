import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { WorkflowEngine } from '@actionbridge/workflows';

export const WORKFLOW_QUEUE_NAME = 'actionbridge-workflow-runs';

export interface WorkflowJobPayload {
  runId: string;
  dispatchGeneration?: number;
  workflowId: string;
  userId: string;
}

function jobIdForRun(runId:string,generation=0):string {
  return generation > 0 ? `${runId}-resume-${generation}` : runId;
}

export interface QueueHealthStatus {
  driver: 'redis' | 'memory';
  ok: boolean;
  latencyMs?: number;
  error?: string;
}

export class WorkflowQueueManager {
  private readonly driver: 'redis' | 'memory';
  private readonly redisUrl: string;
  private readonly workflowEngine: WorkflowEngine;
  private readonly logger: Logger;
  private readonly onRedisReady?: () => void;
  private connection: Redis | null = null;
  private queue: Queue<WorkflowJobPayload> | null = null;
  private worker: Worker<WorkflowJobPayload> | null = null;
  private closing = false;

  constructor(options: {
    driver?: 'redis' | 'memory';
    redisUrl?: string;
    workflowEngine: WorkflowEngine;
    logger: Logger;
    onRedisReady?: () => void;
  }) {
    this.driver = options.driver ?? (process.env.QUEUE_DRIVER === 'memory' ? 'memory' : 'redis');
    this.redisUrl = options.redisUrl ?? process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
    this.workflowEngine = options.workflowEngine;
    this.logger = options.logger;
    this.onRedisReady = options.onRedisReady;
  }

  private createRedisConnection(): Redis {
    const conn = new Redis(this.redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      lazyConnect: true,
      retryStrategy: (times) => (this.closing ? null : Math.min(times * 250, 5_000)),
    });
    conn.on('error', (err) => {
      if (!this.closing) {
        this.logger.warn({ err: err.message }, 'Worker Redis connection error');
      }
    });
    conn.on('reconnecting', () => {
      if (!this.closing) {
        this.logger.info('Worker Redis connection reconnecting');
      }
    });
    conn.on('ready', () => {
      if (!this.closing) {
        this.logger.info('Worker Redis connection ready');
        this.onRedisReady?.();
      }
    });
    return conn;
  }

  private async connectRedisWithRetry(): Promise<void> {
    for (let attempt = 1; attempt <= 5; attempt++) {
      if (!this.connection || this.connection.status === 'end') {
        this.connection = this.createRedisConnection();
      }
      try {
        if (this.connection.status === 'ready') return;
        if (this.connection.status === 'wait') {
          await this.connection.connect();
        } else {
          await new Promise<void>((resolve, reject) => {
            const conn = this.connection!;
            const timer = setTimeout(() => {
              cleanup();
              reject(new Error('Redis connection readiness timed out'));
            }, 5_000);
            const onReady = () => { cleanup(); resolve(); };
            const onErr = (err: Error) => { cleanup(); reject(err); };
            const cleanup = () => {
              clearTimeout(timer);
              conn.off('ready', onReady);
              conn.off('error', onErr);
            };
            conn.once('ready', onReady);
            conn.once('error', onErr);
          });
        }
        return;
      } catch (err) {
        if (attempt === 5) throw err;
        const delayMs = Math.min(4000, 500 * 2 ** (attempt - 1));
        this.logger.warn(
          { attempt, delayMs, err: err instanceof Error ? err.message : String(err) },
          'Worker Redis startup connect failed; retrying'
        );
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }

  async startWorker(): Promise<void> {
    if (this.driver === 'memory') {
      this.logger.info('Worker started in in-memory queue mode (QUEUE_DRIVER=memory).');
      return;
    }

    this.closing = false;
    this.connection = this.createRedisConnection();
    await this.connectRedisWithRetry();

    this.queue = new Queue<WorkflowJobPayload>(WORKFLOW_QUEUE_NAME, {
      connection: this.connection as any,
    });
    this.queue.on('error', (err) => {
      if (!this.closing) {
        this.logger.warn({ err: err.message }, 'BullMQ queue error');
      }
    });

    this.worker = new Worker<WorkflowJobPayload>(
      WORKFLOW_QUEUE_NAME,
      async (job: Job<WorkflowJobPayload>) => {
        const res = await this.workflowEngine.executeRun(job.data.runId, job.data.dispatchGeneration ?? 0);
        if (res.status === 'retrying') {
          throw new Error(res.errorMessage || 'Workflow run marked for retry');
        }
        return res;
      },
      {
        connection: this.connection as any,
        concurrency: 5,
      }
    );

    this.worker.on('error', (err) => {
      if (!this.closing) {
        this.logger.warn({ err: err.message }, 'BullMQ worker error');
      }
    });

    this.worker.on('failed', (job, err) => {
      this.logger.warn(
        { jobId: job?.id, runId: job?.data?.runId, err: err.message },
        'Workflow job attempt failed'
      );
    });

    this.worker.on('completed', (job) => {
      this.logger.info({ jobId: job.id, runId: job.data.runId }, 'Workflow job completed');
    });

    this.logger.info({ queue: WORKFLOW_QUEUE_NAME }, 'BullMQ worker listening on Redis');
  }

  isReady(): boolean {
    if (this.driver === 'memory') return true;
    return Boolean(this.worker?.isRunning() && !this.worker.isPaused() && this.connection?.status === 'ready');
  }

  async heartbeat(
    dispatch: number,
    schedule: number,
    meta?: { startedAt?: number; restarts?: number }
  ): Promise<boolean> {
    if (!this.isReady() || !this.connection) return false;
    const now = Date.now();
    await this.connection.set(
      'actionbridge:automation:v1',
      JSON.stringify({
        now,
        dispatch,
        schedule,
        startedAt: meta?.startedAt ?? null,
        restarts: meta?.restarts ?? 0,
      }),
      'EX',
      30
    );
    return true;
  }

  async enqueueRun(
    payload: WorkflowJobPayload,
    options?: { maxAttempts?: number; backoffMs?: number; backoffType?: 'fixed' | 'exponential' }
  ): Promise<void> {
    if (this.driver === 'memory') {
      // Execute with deterministic bounded retry loop in memory mode
      const maxAttempts = options?.maxAttempts ?? 3;
      const baseBackoff = options?.backoffMs ?? 50;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const res = await this.workflowEngine.executeRun(payload.runId, payload.dispatchGeneration ?? 0);
        if (res.status !== 'retrying') {
          return;
        }
        await new Promise((r) => setTimeout(r, Math.min(2000, baseBackoff * 2 ** (attempt - 1))));
      }
      return;
    }

    if (!this.queue) throw new Error('Redis workflow queue is not initialized.');
    await this.queue.add('execute-workflow-run', payload, {
      jobId: jobIdForRun(payload.runId,payload.dispatchGeneration),
      attempts: options?.maxAttempts ?? 3,
      backoff: {
        type: options?.backoffType ?? 'exponential',
        delay: options?.backoffMs ?? 1000,
      },
      removeOnComplete: 500,
      removeOnFail: 1000,
    });
  }

  get durableDispatchEnabled(): boolean {
    return this.driver === 'redis';
  }

  async getJobState(runId: string, generation=0): Promise<string | undefined> {
    if (!this.queue) throw new Error('Redis workflow queue is not initialized.');
    const job = await this.queue.getJob(jobIdForRun(runId,generation));
    if (!job) return undefined;
    return job.getState();
  }

  async checkHealth(): Promise<QueueHealthStatus> {
    if (this.driver === 'memory') {
      return { driver: 'memory', ok: true, latencyMs: 0 };
    }
    if (!this.connection) {
      return { driver: 'redis', ok: false, error: 'Redis connection not initialized' };
    }
    const started = Date.now();
    try {
      await this.connection.ping();
      return { driver: 'redis', ok: true, latencyMs: Date.now() - started };
    } catch (err) {
      return {
        driver: 'redis',
        ok: false,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.worker) await this.worker.close().catch(() => undefined);
    if (this.queue) await this.queue.close().catch(() => undefined);
    if (this.connection) await this.connection.quit().catch(() => undefined);
  }
}
