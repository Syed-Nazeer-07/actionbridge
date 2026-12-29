import { randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { workflows } from '@actionbridge/db';
import { AppError, hashToken } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from './auth.js';
import type { ApiContext } from './context.js';

// The incoming web address of an automation is its secret, as with other catch hooks.
// Only a hash of the secret is stored, in trigger settings the client cannot write.

const MAX_BODY_BYTES = 256 * 1024;
type Workflow = typeof workflows.$inferSelect;

/** The stored hash and internal version history never leave the top-level workflow payload. */
export function publicWorkflow<T extends Workflow>(workflow: T): T {
  const { hookHash: _hidden, _versions: _versions, ...triggerConfig } = workflow.triggerConfig ?? {};
  return { ...workflow, triggerConfig };
}

/** Keeps server-managed fields a request body cannot set, and drops any a client sends. */
export function hookSettings(requested: Record<string, unknown>, existing?: Workflow): Record<string, unknown> {
  const { hookHash: _hash, hookCreatedAt: _created, _versions: _versions, ...settings } = requested;
  const existingVersions = Array.isArray(existing?.triggerConfig?._versions)
    ? existing.triggerConfig._versions
    : undefined;
  const withVersions = existingVersions ? { ...settings, _versions: existingVersions } : settings;
  if (existing?.triggerType !== 'webhook_incoming') return withVersions;
  const { hookHash, hookCreatedAt } = existing.triggerConfig;
  return hookHash ? { ...withVersions, hookHash, hookCreatedAt } : withVersions;
}

/** Request logs must not contain the secret part of the address. */
export const redactHookUrl = (url: string | undefined) =>
  url?.split('?')[0]!.replace(/^(\/api\/hooks\/[^/]+\/).+/, '$1[redacted]');

function secretMatches(token: string, expected: unknown): boolean {
  if (typeof expected !== 'string') return false;
  const actual = Buffer.from(hashToken(token));
  const stored = Buffer.from(expected);
  return actual.length === stored.length && timingSafeEqual(actual, stored);
}

function eventData(request: FastifyRequest): Record<string, unknown> {
  const raw = typeof request.body === 'string' ? request.body : '';
  if (!raw.trim()) return {};
  if (String(request.headers['content-type']).startsWith('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch {
    throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'The body is not valid JSON.' });
  }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : { value: parsed };
}

export async function registerIncomingWebhookRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);
  const limit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  const owned = async (request: FastifyRequest) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { id } = request.params as { id: string };
    const [workflow] = await ctx.db.select().from(workflows)
      .where(and(eq(workflows.id, id), eq(workflows.userId, auth.user.id))).limit(1);
    if (!workflow) throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Workflow not found.' });
    if (workflow.triggerType !== 'webhook_incoming') {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'This automation is not started by a web address.' });
    }
    return workflow;
  };
  const save = (workflow: Workflow, triggerConfig: Record<string, unknown>) => ctx.db.update(workflows)
    .set({ triggerConfig, updatedAt: new Date() })
    .where(and(eq(workflows.id, workflow.id), eq(workflows.userId, workflow.userId)));

  // Creating a new address replaces the old one.
  app.post('/api/workflows/:id/incoming-webhook', limit, async (request, reply) => {
    const workflow = await owned(request);
    const token = randomBytes(32).toString('base64url');
    const hookCreatedAt = new Date().toISOString();
    await save(workflow, { ...workflow.triggerConfig, hookHash: hashToken(token), hookCreatedAt });
    return reply.code(201).send({ url: `${ctx.getApiBaseUrl()}/api/hooks/${workflow.id}/${token}`, hookCreatedAt });
  });

  app.delete('/api/workflows/:id/incoming-webhook', limit, async (request, reply) => {
    const workflow = await owned(request);
    const { hookHash: _hash, hookCreatedAt: _created, ...rest } = workflow.triggerConfig;
    await save(workflow, rest);
    return reply.send({ ok: true });
  });

  await app.register(async (hooks) => {
    hooks.removeAllContentTypeParsers();
    hooks.addContentTypeParser(['application/json', 'application/x-www-form-urlencoded'], { parseAs: 'string' },
      (_request, body, done) => done(null, body));

    hooks.post('/api/hooks/:workflowId/:token', {
      bodyLimit: MAX_BODY_BYTES,
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          keyGenerator: (request: FastifyRequest) => `hook:${request.ip}:${(request.params as { workflowId: string }).workflowId}`,
        },
      },
    }, async (request, reply) => {
      const { workflowId, token } = request.params as { workflowId: string; token: string };
      const [workflow] = /^[0-9a-f-]{36}$/i.test(workflowId)
        ? await ctx.db.select().from(workflows).where(eq(workflows.id, workflowId)).limit(1)
        : [];
      // One answer for a wrong id, wrong secret or removed address.
      if (!workflow || workflow.triggerType !== 'webhook_incoming' || !secretMatches(token, workflow.triggerConfig.hookHash)) {
        throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'Unknown web address.' });
      }
      if (workflow.paused || !workflow.enabled) {
        throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409, safeMessage: 'This automation is paused.' });
      }

      // A sender that names its delivery can safely retry it. Without a name every call is a new event.
      const delivery = [request.headers['idempotency-key'], request.headers['webhook-id'], request.headers['x-github-delivery']]
        .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
      const { run, deduplicated } = await ctx.workflowEngine.enqueueRun({
        workflow,
        triggerSource: 'webhook_incoming',
        triggerPayload: eventData(request),
        triggerEventId: delivery ? `hook:${hashToken(delivery.trim())}` : undefined,
      });
      if (!deduplicated) {
        await ctx.dispatchWorkflowRun({
          runId: run.id, workflowId: workflow.id, userId: workflow.userId,
          maxAttempts: workflow.retryPolicy.maxAttempts, backoffMs: workflow.retryPolicy.backoffMs,
        });
      }
      return reply.code(202).send({ ok: true, runId: run.id, duplicate: deduplicated });
    });

    // Without this, a browser visit would reach the default 404, which logs the whole address.
    hooks.route({
      method: ['GET', 'PUT', 'PATCH', 'DELETE'],
      url: '/api/hooks/:workflowId/:token',
      handler: async (_request, reply) => reply.code(405).header('Allow', 'POST').send({ error: { message: 'Send a POST request.' } }),
    });
  });
}
