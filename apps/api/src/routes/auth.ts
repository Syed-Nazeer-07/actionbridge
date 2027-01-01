import { randomBytes } from 'node:crypto';
import { and, desc, eq, gt, isNull, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  mcpEndpoints,
  providerConnections,
  sessions,
  toolPolicies,
  users,
} from '@actionbridge/db';
import {
  AppError,
  hashPassword,
  PROVIDER_IDS,
  verifyPassword,
} from '@actionbridge/shared';
import {
  clearAuthCookies,
  createUserSession,
  getAllowedOrigins,
  maybeExtendSession,
  requireSession,
  SESSION_COOKIE_NAME,
  setAuthCookies,
  verifyCsrfRequest,
  verifyBrowserOrigin,
} from '../auth.js';
import type { ApiContext } from '../context.js';
import { AttemptLimit } from '../attempt-limit.js';
import { emailSender, verificationEmail } from '../account-email.js';

const registerSchema = z.object({
  email: z.string().email().max(255),
  name: z.string().trim().min(1).max(120),
  password: z.string().min(8).max(200),
});

const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(200),
});

// A non-account placeholder with the same salt/output sizes as real scrypt
// records. Even absent and Google-only accounts perform password derivation;
// the placeholder is never accepted as a valid credential.
const DUMMY_PASSWORD_HASH = 'scrypt:16384:8:1:' + Buffer.alloc(16).toString('base64') + ':' + Buffer.alloc(64).toString('base64');

const deleteAccountSchema = z.object({
  password: z.string().min(1).max(200).optional(),
  confirmGoogleDeletion: z.literal(true).optional(),
});

export async function registerAuthRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);
  // The per-address limits below cannot be relied on alone, so these do not use the address.
  const logins = new AttemptLimit(10, 15 * 60_000, 'Too many sign-in attempts for this account. Try again in a few minutes.');
  const deletions = new AttemptLimit(10, 15 * 60_000, 'Too many attempts. Try again in a few minutes.');
  const signups = new AttemptLimit(Number(ctx.env.SIGNUP_HOURLY_LIMIT) || 100, 60 * 60_000,
    'Too many new accounts right now. Try again later.');

  app.post(
    '/api/auth/register',
    {
      config: {
        rateLimit: { max: 20, timeWindow: '1 minute' },
      },
    },
    async (request, reply) => {
      verifyBrowserOrigin(request, allowedOrigins);
      const parsed = registerSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          safeMessage: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      const email = parsed.data.email.trim().toLowerCase();
      signups.take('all');
      const passwordHash = await hashPassword(parsed.data.password);
      // Account, default gateway, policy rows and session are one transaction.
      // Unique email conflicts are handled by the database, including races.
      const { user, endpoint, session } = await ctx.db.transaction(async tx => {
        const [user] = await tx.insert(users).values({
          email, name: parsed.data.name, passwordHash,
        }).onConflictDoNothing({ target: users.email }).returning({
          id: users.id, email: users.email, name: users.name, createdAt: users.createdAt,
        });
        if (!user) {
          throw new AppError({
            code: 'VALIDATION_ERROR', statusCode: 409,
            safeMessage: 'An account with that email already exists.',
          });
        }
        const [endpoint] = await tx.insert(mcpEndpoints).values({
          userId: user.id,
          slug: 'u-' + randomBytes(5).toString('hex'),
          name: 'Default MCP Gateway', enabled: true,
          allowedProviders: [...PROVIDER_IDS], requireApprovalForWrites: true,
        }).returning();
        const allTools = ctx.registry.listTools();
        if (allTools.length) {
          await tx.insert(toolPolicies).values(allTools.map(tool => ({
            userId: user.id, endpointId: endpoint!.id, provider: tool.provider,
            toolName: tool.name, enabled: tool.actionType === 'read',
            requireApproval: tool.requiresApprovalByDefault, maxCallsPerMinute: 30,
          })));
        }
        const session = await createUserSession(tx, user.id, request, ctx.env);
        return { user, endpoint: endpoint!, session };
      });
      setAuthCookies(reply, session.rawToken, session.csrfToken, session.expiresAt, ctx.env);
      if (emailSender(ctx.env)) {
        // Signing up never waits for, or depends on, the mail service.
        void verificationEmail(ctx, user).catch(() => { app.log.warn('Verification email could not be sent'); });
      }

      return reply.code(201).send({
        user,
        csrfToken: session.csrfToken,
        defaultEndpoint: endpoint,
      });
    }
  );

  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: { max: 20, timeWindow: '1 minute' },
      },
    },
    async (request, reply) => {
      verifyBrowserOrigin(request, allowedOrigins);
      const parsed = loginSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          safeMessage: 'Valid email and password are required.',
        });
      }

      const email = parsed.data.email.trim().toLowerCase();
      logins.take(email);
      const [user] = await ctx.db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      const passwordAccount = user && user.passwordHash.startsWith('scrypt:');
      const valid = await verifyPassword(parsed.data.password, passwordAccount ? user.passwordHash : DUMMY_PASSWORD_HASH);
      if (!user || !passwordAccount || !valid) {
        throw new AppError({
          code: 'UNAUTHORIZED',
          statusCode: 401,
          safeMessage: 'Invalid email or password.',
        });
      }
      logins.clear(email);

      const session = await createUserSession(ctx.db, user.id, request, ctx.env);
      setAuthCookies(reply, session.rawToken, session.csrfToken, session.expiresAt, ctx.env);

      return reply.send({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          createdAt: user.createdAt,
        },
        csrfToken: session.csrfToken,
      });
    }
  );

  app.post('/api/auth/logout', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    await ctx.db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.id, auth.session.id), eq(sessions.userId, auth.user.id)));

    clearAuthCookies(reply);
    return reply.send({ ok: true });
  });

  app.get('/api/auth/me', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    await maybeExtendSession(ctx.db, reply, auth, request.cookies?.[SESSION_COOKIE_NAME], ctx.env);
    const identity = { user: {...auth.user, signInMethod: auth.signInMethod}, csrfToken: auth.session.csrfToken };
    // The shell and homepage only need identity. Preserve the original full
    // response for existing clients, without an unnecessary endpoint query.
    if ((request.query as { view?: unknown })?.view === 'identity') return reply.send(identity);
    const [endpoint] = await ctx.db.select().from(mcpEndpoints).where(eq(mcpEndpoints.userId, auth.user.id)).limit(1);
    return reply.send({ ...identity, defaultEndpoint: endpoint ?? null });
  });

  app.get('/api/auth/sessions', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const now = new Date();
    const rows = await ctx.db
      .select({
        id: sessions.id,
        userAgent: sessions.userAgent,
        ipAddress: sessions.ipAddress,
        expiresAt: sessions.expiresAt,
        lastSeenAt: sessions.lastSeenAt,
        revokedAt: sessions.revokedAt,
        createdAt: sessions.createdAt,
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, auth.user.id),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, now)
        )
      )
      .orderBy(desc(sessions.lastSeenAt));

    return reply.header('Cache-Control', 'private, no-store').send({
      sessions: rows.map((r) => ({
        ...r,
        isCurrent: r.id === auth.session.id,
      })),
    });
  });

  app.delete('/api/auth/sessions', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const now = new Date();

    const updated = await ctx.db
      .update(sessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(sessions.userId, auth.user.id),
          ne(sessions.id, auth.session.id),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, now)
        )
      )
      .returning({ id: sessions.id });

    return reply.header('Cache-Control', 'no-store').send({
      ok: true,
      revokedCount: updated.length,
    });
  });

  app.delete('/api/auth/sessions/:id', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    const { id } = request.params as { id: string };

    const updated = await ctx.db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.id, id), eq(sessions.userId, auth.user.id)))
      .returning({ id: sessions.id });

    if (updated.length === 0) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        safeMessage: 'Session not found.',
      });
    }

    if (id === auth.session.id) {
      clearAuthCookies(reply);
    }

    return reply.send({ ok: true, revokedSessionId: id });
  });

  app.delete('/api/auth/account', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);

    const parsed = deleteAccountSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        safeMessage: 'Password confirmation is required to delete your account.',
      });
    }

    const [user] = await ctx.db
      .select()
      .from(users)
      .where(eq(users.id, auth.user.id))
      .limit(1);

    const [currentSession] = await ctx.db.select({createdAt:sessions.createdAt}).from(sessions).where(eq(sessions.id,auth.session.id)).limit(1);
    deletions.take(auth.user.id);
    const valid = user?.googleSubject && user.passwordHash === 'google-only'
      ? parsed.data.confirmGoogleDeletion === true && !!currentSession && Date.now()-currentSession.createdAt.getTime() < 5*60*1000
      : !!user && !!parsed.data.password && await verifyPassword(parsed.data.password,user.passwordHash);
    if (!user || !valid) {
      throw new AppError({
        code: 'UNAUTHORIZED',
        statusCode: 401,
        safeMessage: user?.googleSubject ? 'Sign out and sign in with Google again before deleting your account.' : 'Incorrect password confirmation.',
      });
    }

    // Best-effort upstream revocation of connected provider OAuth tokens
    const conns = await ctx.db
      .select()
      .from(providerConnections)
      .where(eq(providerConnections.userId, user.id));

    for (const conn of conns) {
      const adapter = ctx.registry.getProvider(conn.provider);
      if (adapter?.revokeToken && conn.encryptedAccessToken) {
        try {
          const decrypted = ctx.tokenManager.decryptConnection(conn);
          await adapter.revokeToken(decrypted, ctx.fetchImpl, ctx.env);
        } catch {
          // Continue cascade delete regardless of upstream availability
        }
      }
    }

    await ctx.db.delete(users).where(eq(users.id, user.id));
    clearAuthCookies(reply);

    return reply.send({ ok: true, deletedUserId: user.id });
  });
}
