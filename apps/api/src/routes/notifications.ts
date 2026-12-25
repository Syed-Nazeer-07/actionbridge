import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@actionbridge/shared';
import { NOTICE_CHANNELS } from '@actionbridge/mcp-server/approval-notices';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';

const body = z.object({ channel: z.enum(NOTICE_CHANNELS).nullable(), target: z.string().trim().max(100).default('') });

export async function registerNotificationRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);
  const notices = ctx.toolEngine.notices;

  app.get('/api/notifications', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    return reply.header('Cache-Control', 'private, no-store').send(await notices.settings(auth.user.id));
  });

  app.get('/api/notifications/chats', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    return reply.header('Cache-Control', 'private, no-store').send(await notices.telegramChats(auth.user.id));
  });

  app.put('/api/notifications', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const parsed = body.safeParse(request.body);
    if (!parsed.success || (parsed.data.channel && !parsed.data.target)) {
      throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Choose where to send notices and enter the chat or channel ID.' });
    }
    const { channel, target } = parsed.data;
    // Saved only if a test message really arrives.
    if (channel) await notices.send(auth.user.id, channel, target, 'ActionBridge: approval notices will arrive here.');
    await notices.save(auth.user.id, channel, target);
    return reply.send(await notices.settings(auth.user.id));
  });
}
