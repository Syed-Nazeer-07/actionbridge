import type { FastifyInstance } from 'fastify';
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

export async function registerHealthRoutes(app: FastifyInstance, ctx: ApiContext) {
  app.get('/health', async (_request, reply) => {
    const [db, queue] = await Promise.all([publicDatabaseHealth(ctx), publicQueueHealth(ctx)]);
    const ok = db.ok && queue.ok;

    return reply.header('Cache-Control', 'no-store').code(ok ? 200 : 503).send({
      status: ok ? 'ok' : 'degraded',
      service: 'actionbridge-api',
      revision: /^[a-f0-9]{40}$/i.test(ctx.env.RENDER_GIT_COMMIT ?? '')
        ? ctx.env.RENDER_GIT_COMMIT!.slice(0, 12) : null,
      timestamp: new Date().toISOString(),
      mcpSdkVersion: '@modelcontextprotocol/server@2.4.0',
      providersCount: ctx.registry.listProviders().length,
      toolsCount: ctx.registry.listTools().length,
      database: db,
      queue,
    });
  });

  app.get('/ready/automation', async (_request, reply) => {
    const automation = await ctx.automationHealth();
    const ready = automation === 'healthy';
    return reply.header('Cache-Control', 'no-store').code(ready ? 200 : 503).send({ ready, automation });
  });

  app.get('/ready', async (_request, reply) => {
    const db = await publicDatabaseHealth(ctx);
    return reply.header('Cache-Control', 'no-store').code(db.ok ? 200 : 503).send({ ready: db.ok, database: db });
  });

  app.get('/metrics', async (_request, reply) => {
    return reply
      .header('Cache-Control', 'no-store')
      .header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .send(await ctx.metrics.render(ctx.db));
  });
}
