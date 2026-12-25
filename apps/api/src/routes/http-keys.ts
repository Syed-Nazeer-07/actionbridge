import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listHttpKeys, removeHttpKey, saveHttpKey } from '@actionbridge/mcp-server/http-tool';
import { AppError } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';

// API keys for automation HTTP steps. A key can be replaced or removed, never read back.

const host = z.string().max(260).regex(/^(\[[0-9a-f:]+\]|[a-z0-9.-]+)(:\d{1,5})?$/i)
  .transform((value) => value.toLowerCase().replace(/:443$/, ''));
// Headers that would change where or how the request is sent.
const RESERVED = ['host', 'content-length', 'content-type', 'connection', 'transfer-encoding', 'accept-encoding', 'upgrade', 'te'];
const keySchema = z.object({
  host,
  header: z.string().regex(/^[A-Za-z0-9-]{1,64}$/).refine((name) => !RESERVED.includes(name.toLowerCase())),
  value: z.string().trim().min(1).max(4000).regex(/^[\x20-\x7e]+$/),
});

export async function registerHttpKeyRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);
  const limit = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  const invalid = (safeMessage: string) => new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage });

  app.get('/api/http-keys', async (request, reply) => {
    const { user } = await requireSession(request, ctx.db);
    return reply.send({ keys: await listHttpKeys(ctx.db, user.id) });
  });

  app.put('/api/http-keys', limit, async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const parsed = keySchema.safeParse(request.body);
    if (!parsed.success) throw invalid('Give a host, a header name such as Authorization, and a one-line key.');
    await saveHttpKey(ctx.db, ctx.keyring, auth.user.id, parsed.data);
    return reply.send({ ok: true });
  });

  app.delete('/api/http-keys/:host', limit, async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const parsed = host.safeParse((request.params as { host: string }).host);
    if (!parsed.success || !(await removeHttpKey(ctx.db, auth.user.id, parsed.data))) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404, safeMessage: 'No saved key for that host.' });
    }
    return reply.send({ ok: true });
  });
}
