import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  addCustomServer,
  listCustomServers,
  removeCustomServer,
  setCustomServerClients,
  syncCustomServer,
} from '@actionbridge/mcp-server/custom-servers';
import { AppError, CUSTOM_PROVIDER_PATTERN } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';

const tokenIds = z.array(z.uuid()).max(100);
const serverToken = z.string().trim().max(4096).regex(/^[\x21-\x7e]*$/, 'The token may not contain spaces or line breaks.');
const addBody = z.object({
  name: z.string().trim().min(1).max(40),
  url: z.string().trim().max(2048),
  token: serverToken.default(''),
  tokenIds: tokenIds.default([]),
}).strict();
const syncBody = z.object({ token: serverToken.min(1).optional() }).strict();
const clientsBody = z.object({ tokenIds }).strict();
const idParams = z.object({ id: z.string().regex(CUSTOM_PROVIDER_PATTERN) });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: result.error.issues.map((issue) => issue.message).join('; ') });
  }
  return result.data;
}

export async function registerCustomServerRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);
  // These make ActionBridge call an address the user supplied, so they are limited harder.
  const outbound = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  async function owner(request: FastifyRequest) {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    return auth.user.id;
  }

  app.get('/api/custom-servers', async (request, reply) => {
    const { user } = await requireSession(request, ctx.db);
    return reply.header('Cache-Control', 'private, no-store').send({ servers: await listCustomServers(ctx.db, user.id) });
  });

  app.post('/api/custom-servers', outbound, async (request, reply) => {
    const userId = await owner(request);
    const body = parse(addBody, request.body);
    const id = await addCustomServer({ db: ctx.db, keyring: ctx.keyring, userId, remoteFetch: ctx.remoteFetch, ...body });
    return reply.code(201).send({ id });
  });

  app.post('/api/custom-servers/:id/sync', outbound, async (request, reply) => {
    const userId = await owner(request);
    const { id } = parse(idParams, request.params);
    const { token } = parse(syncBody, request.body ?? {});
    return reply.send(await syncCustomServer({
      db: ctx.db, keyring: ctx.keyring, userId, id, token, remoteFetch: ctx.remoteFetch,
      decrypt: (row) => ctx.tokenManager.decryptConnection(row).accessToken,
    }));
  });

  app.put('/api/custom-servers/:id/clients', async (request, reply) => {
    const userId = await owner(request);
    const { id } = parse(idParams, request.params);
    await setCustomServerClients(ctx.db, userId, id, parse(clientsBody, request.body).tokenIds);
    return reply.send({ ok: true });
  });

  app.delete('/api/custom-servers/:id', async (request, reply) => {
    const userId = await owner(request);
    await removeCustomServer(ctx.db, userId, parse(idParams, request.params).id);
    return reply.send({ ok: true });
  });
}
