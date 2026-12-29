import type { FastifyInstance } from 'fastify';
import { constantTimeEqualStrings } from '@actionbridge/shared';
import type { ApiContext } from '../context.js';

// Public operational endpoints expose only explicitly selected status fields,
// never exception text, connection details or arbitrary adapter output.
async function publicDatabaseHealth(ctx: ApiContext) {
  try {
    const result = await ctx.dbHandle.healthCheck();
    return { ok: result.ok, dialect: result.dialect, latencyMs: result.latencyMs };
  } catch {
    return { ok: false, dialect: ctx.dbHandle.dialect, latencyMs: 0 };
  }
}

async function publicQueueHealth(ctx: ApiContext) {
  try {
    const result = await ctx.checkQueueHealth();
    return { driver: result.driver, ok: result.ok, latencyMs: result.latencyMs };
  } catch {
    return { driver: ctx.env.QUEUE_DRIVER === 'memory' ? 'memory' : 'redis', ok: false };
  }
}

async function publicWorkerHealth(ctx: ApiContext) {
  try {
    const result = await ctx.checkWorkerHealth();
    return {
      status: result.status,
      ok: result.ok,
      lastHeartbeatAt: result.lastHeartbeatAt,
      lastDispatchAt: result.lastDispatchAt,
      lastScheduleAt: result.lastScheduleAt,
      heartbeatAgeMs: result.heartbeatAgeMs,
      restarts: result.restarts,
    };
  } catch {
    return {
      status: 'offline' as const,
      ok: false,
      lastHeartbeatAt: null,
      lastDispatchAt: null,
      lastScheduleAt: null,
      heartbeatAgeMs: null,
      restarts: 0,
    };
  }
}

// Metrics count activity across every account. A configured METRICS_TOKEN is
// always required; without one the route is open only in development and tests.
function mayReadMetrics(env: NodeJS.ProcessEnv, authorization: string | undefined) {
  if (env.METRICS_TOKEN) return constantTimeEqualStrings(authorization ?? '', `Bearer ${env.METRICS_TOKEN}`);
  return env.NODE_ENV === 'development' || env.NODE_ENV === 'test';
}

export async function registerHealthRoutes(app: FastifyInstance, ctx: ApiContext) {
  app.get('/health', async (_request, reply) => {
    const [db, queue, worker] = await Promise.all([
      publicDatabaseHealth(ctx),
      publicQueueHealth(ctx),
      publicWorkerHealth(ctx),
    ]);
    const api = {
      ok: true,
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - ctx.startedAtMs) / 1000)),
    };
    const ok = db.ok && queue.ok && worker.ok;

    return reply.header('Cache-Control', 'no-store').code(ok ? 200 : 503).send({
      status: ok ? 'ok' : 'degraded',
      service: 'actionbridge-api',
      revision: /^[a-f0-9]{40}$/i.test(ctx.env.RENDER_GIT_COMMIT ?? '')
        ? ctx.env.RENDER_GIT_COMMIT!.slice(0, 12) : null,
      timestamp: new Date().toISOString(),
      mcpSdkVersion: '@modelcontextprotocol/server@2.4.0',
      providersCount: ctx.registry.listProviders().length,
      toolsCount: ctx.registry.listTools().length,
      api,
      database: db,
      queue,
      worker,
      services: {
        api,
        database: db,
        queue,
        worker,
      },
    });
  });

  app.get('/ready/automation', async (_request, reply) => {
    const worker = await publicWorkerHealth(ctx);
    const ready = worker.status === 'healthy';
    return reply.header('Cache-Control', 'no-store').code(ready ? 200 : 503).send({
      ready,
      automation: worker.status,
      worker,
    });
  });

  app.get('/ready', async (_request, reply) => {
    const db = await publicDatabaseHealth(ctx);
    const api = {
      ok: true,
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - ctx.startedAtMs) / 1000)),
    };
    return reply.header('Cache-Control', 'no-store').code(db.ok ? 200 : 503).send({
      ready: db.ok,
      api,
      database: db,
    });
  });

  app.get('/metrics', async (request, reply) => {
    if (!mayReadMetrics(ctx.env, request.headers.authorization)) return reply.callNotFound();
    return reply
      .header('Cache-Control', 'no-store')
      .header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .send(await ctx.metrics.render(ctx.db));
  });
}
