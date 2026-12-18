import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { workflows } from '@actionbridge/db';
import { AppError } from '@actionbridge/shared';
import type { ApiContext } from '../context.js';
import { registerGitHubSubscriptionIngress,registerGitHubSubscriptionManagementRoutes } from '../github-webhook-subscriptions.js';
import { matchesWebhookFilter, webhookResourceId } from '../webhook-source.js';

// A provider signature authenticates the sender, not the ActionBridge tenant.
// Only trusted deployment configuration may bind an external resource to an owner.
function resolveWebhookOwner(rawBindings: string | undefined, resourceId: unknown): string {
  if (!rawBindings?.trim()) {
    throw new AppError({ code: 'CONFIG_ERROR', statusCode: 503, safeMessage: 'Webhook routing is not configured.' });
  }
  let bindings: unknown;
  try { bindings = JSON.parse(rawBindings); } catch {
    throw new AppError({ code: 'CONFIG_ERROR', statusCode: 503, safeMessage: 'Invalid webhook routing configuration.' });
  }
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings) ||
      Object.values(bindings).some((value) => typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))) {
    throw new AppError({ code: 'CONFIG_ERROR', statusCode: 503, safeMessage: 'Invalid webhook routing configuration.' });
  }
  const id = webhookResourceId(resourceId);
  const routes = bindings as Record<string, string>;
  if (!id || !Object.hasOwn(routes, id)) {
    throw new AppError({ code: 'FORBIDDEN', statusCode: 403, safeMessage: 'Webhook source is not authorized.' });
  }
  return routes[id]!;
}

export async function registerWebhookRoutes(app: FastifyInstance, ctx: ApiContext) {
  await registerGitHubSubscriptionManagementRoutes(app,ctx);
  await app.register(async function webhookScope(scoped) {
    scoped.removeAllContentTypeParsers();
    scoped.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_req, body, done) => {
        done(null, body);
      }
    );

    registerGitHubSubscriptionIngress(scoped,ctx);

    scoped.post('/api/webhooks/github', async (request, reply) => {
      const secret = ctx.env.GITHUB_WEBHOOK_SECRET?.trim() || '';
      if (!secret) {
        throw new AppError({
          code: 'CONFIG_ERROR',
          statusCode: 503,
          safeMessage: 'GITHUB_WEBHOOK_SECRET is not configured.',
        });
      }

      const rawBody = Buffer.isBuffer(request.body)
        ? request.body
        : Buffer.from(JSON.stringify(request.body ?? {}), 'utf8');

      const adapter = ctx.registry.getProvider('github');
      const verified = adapter?.verifyWebhookSignature?.({
        headers: request.headers,
        rawBody,
        secret,
      });

      if (!verified) {
        throw new AppError({
          code: 'UNAUTHORIZED',
          statusCode: 401,
          safeMessage: 'Invalid GitHub webhook signature.',
        });
      }

      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
      } catch {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          safeMessage: 'Invalid JSON webhook payload.',
        });
      }

      const eventName = String(request.headers['x-github-event'] ?? 'unknown');
      const deliveryId = String(request.headers['x-github-delivery'] ?? '');
      const action = typeof payload.action === 'string' ? payload.action : undefined;

      const repository = payload.repository && typeof payload.repository === 'object'
        ? payload.repository as Record<string, unknown> : {};
      const ownerId = resolveWebhookOwner(ctx.env.GITHUB_WEBHOOK_OWNER_BINDINGS, repository.id);
      if (!deliveryId) {
        throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Missing GitHub delivery identifier.' });
      }
      const matching = await ctx.db
        .select()
        .from(workflows)
        .where(
          and(
            eq(workflows.userId, ownerId),
            eq(workflows.enabled, true),
            eq(workflows.paused, false),
            eq(workflows.triggerType, 'webhook_github')
          )
        );

      const triggeredRunIds: string[] = [];
      for (const wf of matching) {
        if(wf.triggerConfig?.sourceMode==='registered') continue;
        const expectedEvent = wf.triggerConfig?.event;
        const expectedAction = wf.triggerConfig?.action;
        if (!matchesWebhookFilter(wf.triggerConfig?.repositoryId, repository.id)) continue;
        if (expectedEvent && expectedEvent !== eventName) continue;
        if (expectedAction && expectedAction !== action) continue;

        const eventId = deliveryId ? `github:${deliveryId}` : undefined;
        const { run, deduplicated } = await ctx.workflowEngine.enqueueRun({
          workflow: wf,
          triggerSource: `webhook_github:${eventName}`,
          triggerEventId: eventId,
          triggerPayload: payload,
        });

        if (!deduplicated) {
          triggeredRunIds.push(run.id);
          await ctx.dispatchWorkflowRun({
            runId: run.id,
            workflowId: wf.id,
            userId: wf.userId,
            maxAttempts: wf.retryPolicy?.maxAttempts,
            backoffMs: wf.retryPolicy?.backoffMs,
          });
        }
      }

      return reply.send({ ok: true, event: eventName, triggeredRunIds });
    });

    scoped.post('/api/webhooks/slack', async (request, reply) => {
      const secret = ctx.env.SLACK_SIGNING_SECRET?.trim() || '';
      if (!secret) {
        throw new AppError({
          code: 'CONFIG_ERROR',
          statusCode: 503,
          safeMessage: 'SLACK_SIGNING_SECRET is not configured.',
        });
      }

      const rawBody = Buffer.isBuffer(request.body)
        ? request.body
        : Buffer.from(JSON.stringify(request.body ?? {}), 'utf8');

      const adapter = ctx.registry.getProvider('slack');
      const verified = adapter?.verifyWebhookSignature?.({
        headers: request.headers,
        rawBody,
        secret,
      });

      if (!verified) {
        throw new AppError({
          code: 'UNAUTHORIZED',
          statusCode: 401,
          safeMessage: 'Invalid Slack webhook signature.',
        });
      }

      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
      } catch {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          safeMessage: 'Invalid JSON webhook payload.',
        });
      }

      if (payload.type === 'url_verification' && typeof payload.challenge === 'string') {
        return reply.send({ challenge: payload.challenge });
      }

      const eventId = typeof payload.event_id === 'string' ? `slack:${payload.event_id}` : undefined;
      const eventObj =
        payload.event && typeof payload.event === 'object'
          ? (payload.event as Record<string, unknown>)
          : {};
      const eventType = typeof eventObj.type === 'string' ? eventObj.type : String(payload.type ?? '');

      const ownerId = resolveWebhookOwner(ctx.env.SLACK_WEBHOOK_OWNER_BINDINGS, payload.team_id);
      if (!eventId || eventId === 'slack:') {
        throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Missing Slack event identifier.' });
      }
      const matching = await ctx.db
        .select()
        .from(workflows)
        .where(
          and(
            eq(workflows.userId, ownerId),
            eq(workflows.enabled, true),
            eq(workflows.paused, false),
            eq(workflows.triggerType, 'webhook_slack')
          )
        );

      const triggeredRunIds: string[] = [];
      for (const wf of matching) {
        const expectedType = wf.triggerConfig?.eventType;
        if (!matchesWebhookFilter(wf.triggerConfig?.teamId,payload.team_id) || !matchesWebhookFilter(wf.triggerConfig?.channelId,eventObj.channel)) continue;
        if (expectedType && expectedType !== eventType) continue;

        const { run, deduplicated } = await ctx.workflowEngine.enqueueRun({
          workflow: wf,
          triggerSource: `webhook_slack:${eventType}`,
          triggerEventId: eventId,
          triggerPayload: payload,
        });

        if (!deduplicated) {
          triggeredRunIds.push(run.id);
          await ctx.dispatchWorkflowRun({
            runId: run.id,
            workflowId: wf.id,
            userId: wf.userId,
            maxAttempts: wf.retryPolicy?.maxAttempts,
            backoffMs: wf.retryPolicy?.backoffMs,
          });
        }
      }

      return reply.send({ ok: true, eventType, triggeredRunIds });
    });
  });
}
