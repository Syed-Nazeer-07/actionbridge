import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { workflows } from '@actionbridge/db';
import { AppError } from '@actionbridge/shared';
import type { ApiContext } from '../context.js';

export async function registerWebhookRoutes(app: FastifyInstance, ctx: ApiContext) {
  await app.register(async function webhookScope(scoped) {
    scoped.removeAllContentTypeParsers();
    scoped.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_req, body, done) => {
        done(null, body);
      }
    );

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

      const matching = await ctx.db
        .select()
        .from(workflows)
        .where(
          and(
            eq(workflows.enabled, true),
            eq(workflows.paused, false),
            eq(workflows.triggerType, 'webhook_github')
          )
        );

      const triggeredRunIds: string[] = [];
      for (const wf of matching) {
        const expectedEvent = wf.triggerConfig?.event;
        const expectedAction = wf.triggerConfig?.action;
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

      const matching = await ctx.db
        .select()
        .from(workflows)
        .where(
          and(
            eq(workflows.enabled, true),
            eq(workflows.paused, false),
            eq(workflows.triggerType, 'webhook_slack')
          )
        );

      const triggeredRunIds: string[] = [];
      for (const wf of matching) {
        const expectedType = wf.triggerConfig?.eventType;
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
