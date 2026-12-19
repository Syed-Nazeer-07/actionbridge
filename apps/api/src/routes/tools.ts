import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mcpEndpoints, providerConnections, toolPolicies } from '@actionbridge/db';
import { hasRequiredScopes } from '@actionbridge/providers';
import { AppError } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';

const executeBodySchema = z.object({
  arguments: z.record(z.string(), z.unknown()).default({}),
  approvalId: z.string().uuid().optional(),
  idempotencyKey: z.string().max(128).optional(),
});

export async function registerToolRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);

  app.get('/api/tools', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);

    const [connections, endpoints] = await Promise.all([
      ctx.db
        .select({ provider: providerConnections.provider, status: providerConnections.status, scopes: providerConnections.scopes })
        .from(providerConnections)
        .where(eq(providerConnections.userId, auth.user.id)),
      ctx.db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId, auth.user.id)).limit(1),
    ]);

    const endpoint = endpoints[0];
    const policies = endpoint
      ? await ctx.db.select().from(toolPolicies).where(eq(toolPolicies.endpointId, endpoint.id))
      : [];

    const connByProvider = new Map(connections.map((c) => [c.provider, c]));
    const policyByTool = new Map(policies.map((p) => [p.toolName, p]));

    const catalog = ctx.registry.listCatalog().map((item) => {
      const conn = connByProvider.get(item.provider);
      const toolDef = ctx.registry.getTool(item.name)!;
      const scopeCheck =
        conn && conn.status === 'connected'
          ? hasRequiredScopes(toolDef, conn.scopes ?? [])
          : { ok: false, missingScopes: item.requiredScopes };
      const policy = policyByTool.get(item.name);

      return {
        ...item,
        connected: conn?.status === 'connected',
        scopesSatisfied: scopeCheck.ok,
        missingScopes: scopeCheck.missingScopes,
        enabledOnMcp: Boolean(policy?.enabled),
        requireApproval:
          policy?.requireApproval ??
          (item.requiresApprovalByDefault ||
            (Boolean(endpoint?.requireApprovalForWrites) && item.actionType !== 'read')),
      };
    });

    return reply.header('Cache-Control','private, no-store').send({ tools: catalog });
  });

  app.post('/api/tools/:toolName/execute', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    const { toolName } = request.params as { toolName: string };
    const parsed = executeBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Request body must include an "arguments" object.',
      });
    }

    const rawArgs: Record<string, unknown> = {
      ...parsed.data.arguments,
      ...(parsed.data.approvalId ? { _approvalId: parsed.data.approvalId } : {}),
      ...(parsed.data.idempotencyKey ? { _idempotencyKey: parsed.data.idempotencyKey } : {}),
    };

    try {
      const result = await ctx.toolEngine.executeTool({
        userId: auth.user.id,
        toolName,
        rawArguments: rawArgs,
        source: 'explorer',
      });
      ctx.metrics.incTool(result.provider, 'success');
      return reply.send(result);
    } catch (err) {
      const tool = ctx.registry.getTool(toolName);
      ctx.metrics.incTool(tool?.provider ?? 'unknown', 'error');
      throw err;
    }
  });
}
