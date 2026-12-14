import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../context.js';

export async function registerHealthRoutes(app: FastifyInstance, ctx: ApiContext) {
  app.get('/health', async (_request, reply) => {
    const [db, queue] = await Promise.all([ctx.dbHandle.healthCheck(), ctx.checkQueueHealth()]);
    const ok = db.ok && (queue.driver === 'memory' || queue.ok);

    return reply.code(ok ? 200 : 503).send({
      status: ok ? 'ok' : 'degraded',
      service: 'actionbridge-api',
      timestamp: new Date().toISOString(),
      mcpSdkVersion: '@modelcontextprotocol/server@2.4.0',
      providersCount: ctx.registry.listProviders().length,
      toolsCount: ctx.registry.listTools().length,
      database: db,
      queue,
    });
  });

  app.get('/ready', async (_request, reply) => {
    const db = await ctx.dbHandle.healthCheck();
    return reply.code(db.ok ? 200 : 503).send({ ready: db.ok, database: db });
  });

  app.get('/metrics', async (_request, reply) => {
    return reply
      .header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .send(ctx.metrics.renderPrometheus());
  });
}
