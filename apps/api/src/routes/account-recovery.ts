import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mcpAccessTokens, mcpOauthCodes, sessions, users, workflows } from '@actionbridge/db';
import { AppError, hashPassword } from '@actionbridge/shared';
import { getAllowedOrigins, requireSession, verifyBrowserOrigin, verifyCsrfRequest } from '../auth.js';
import type { ApiContext } from '../context.js';
import { accountUrl, emailSender, linkMatches, readLink, sendAccountEmail, signLink, verificationEmail } from '../account-email.js';

const forgot = z.object({ email: z.string().email().max(255) });
const reset = z.object({ token: z.string().max(200), password: z.string().min(8).max(200) });
const verify = z.object({ token: z.string().max(200) });
const HOUR = 60 * 60_000;

export async function registerAccountRecoveryRoutes(app: FastifyInstance, ctx: ApiContext) {
  const allowedOrigins = getAllowedOrigins(ctx.env);
  const limited = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });
  /** Stops one address being flooded from many places. */
  const mailed = new Map<string, number[]>();
  const mayMail = (key: string) => {
    const now = Date.now();
    const times = (mailed.get(key) ?? []).filter((time) => now - time < HOUR);
    if (times.length >= 5 || (times.length && now - times[times.length - 1]! < 60_000)) return false;
    if (mailed.size >= 5000) mailed.delete(mailed.keys().next().value!);
    mailed.set(key, [...times, now]);
    return true;
  };
  const requireEmail = () => {
    if (!emailSender(ctx.env)) throw new AppError({ code: 'CONFIG_ERROR', statusCode: 503, safeMessage: 'Email is not set up on this server.' });
  };
  const badLink = () => new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'This link is invalid or has expired. Ask for a new one.' });

  app.get('/api/auth/email', async (_request, reply) => reply.header('Cache-Control', 'no-store').send({ enabled: !!emailSender(ctx.env) }));

  app.post('/api/auth/password/forgot', limited(5), async (request, reply) => {
    verifyBrowserOrigin(request, allowedOrigins);
    requireEmail();
    const parsed = forgot.safeParse(request.body);
    if (!parsed.success) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Enter a valid email address.' });
    const email = parsed.data.email.trim().toLowerCase();
    // The answer is the same whether or not the account exists, and does not wait for the mail.
    void (async () => {
      const [user] = await ctx.db.select().from(users).where(eq(users.email, email)).limit(1);
      if (!user?.passwordHash.startsWith('scrypt:') || !mayMail('reset:' + email)) return;
      const link = accountUrl(ctx, '/reset-password', signLink(ctx, 'reset', user.id, user.passwordHash, 30));
      await sendAccountEmail(ctx, email, 'Reset your ActionBridge password',
        `Open this link within 30 minutes to choose a new password:\n\n${link}\n\nIf you did not ask for this, ignore this message. Your password is unchanged.`);
    })().catch(() => { app.log.warn('Password reset email could not be sent'); });
    return reply.send({ ok: true });
  });

  app.post('/api/auth/password/reset', limited(10), async (request, reply) => {
    verifyBrowserOrigin(request, allowedOrigins);
    const parsed = reset.safeParse(request.body);
    if (!parsed.success) throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Choose a password with at least 8 characters.' });
    const link = readLink(parsed.data.token);
    if (!link) throw badLink();
    const [user] = await ctx.db.select().from(users).where(eq(users.id, link.userId)).limit(1);
    if (!user?.passwordHash.startsWith('scrypt:') || !linkMatches(ctx, 'reset', link, user.passwordHash)) throw badLink();
    const passwordHash = await hashPassword(parsed.data.password);
    const now = new Date();
    await ctx.db.transaction(async (tx) => {
      // Conditional on the old hash, so two uses of one link cannot both win.
      const changed = await tx.update(users).set({ passwordHash, updatedAt: now, emailVerifiedAt: user.emailVerifiedAt ?? now })
        .where(and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash))).returning({ id: users.id });
      if (!changed.length) throw badLink();
      await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));
      await tx.update(mcpAccessTokens).set({ revokedAt: now }).where(and(eq(mcpAccessTokens.userId, user.id), isNull(mcpAccessTokens.revokedAt)));
      await tx.delete(mcpOauthCodes).where(eq(mcpOauthCodes.userId, user.id));
      // An unproven address may have been registered by someone else first:
      // nothing they automated should keep running for the real owner.
      if (!user.emailVerifiedAt) await tx.update(workflows).set({ paused: true }).where(eq(workflows.userId, user.id));
    });
    // Nor should their chat keep receiving the owner's approval notices.
    if (!user.emailVerifiedAt) await ctx.toolEngine.notices.save(user.id, null, '');
    return reply.send({ ok: true });
  });

  app.get('/api/auth/email/verification', async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    const [user] = await ctx.db.select().from(users).where(eq(users.id, auth.user.id)).limit(1);
    return reply.header('Cache-Control', 'private, no-store').send({ enabled: !!emailSender(ctx.env), verified: !!(user?.emailVerifiedAt || user?.googleSubject) });
  });

  app.post('/api/auth/email/verification', limited(5), async (request, reply) => {
    const auth = await requireSession(request, ctx.db);
    verifyCsrfRequest(request, auth.session, allowedOrigins);
    requireEmail();
    const [user] = await ctx.db.select().from(users).where(eq(users.id, auth.user.id)).limit(1);
    if (!user || user.emailVerifiedAt || user.googleSubject) return reply.send({ ok: true });
    if (!mayMail('verify:' + user.email)) throw new AppError({ code: 'RATE_LIMITED', statusCode: 429, safeMessage: 'A link was sent a moment ago. Check your inbox, or try again later.' });
    try { await verificationEmail(ctx, user); }
    catch { throw new AppError({ code: 'UPSTREAM_ERROR', statusCode: 502, safeMessage: 'The email could not be sent. Try again later.' }); }
    return reply.send({ ok: true });
  });

  app.post('/api/auth/email/verify', limited(10), async (request, reply) => {
    verifyBrowserOrigin(request, allowedOrigins);
    const parsed = verify.safeParse(request.body);
    const link = parsed.success ? readLink(parsed.data.token) : null;
    if (!link) throw badLink();
    const [user] = await ctx.db.select().from(users).where(eq(users.id, link.userId)).limit(1);
    if (!user || !linkMatches(ctx, 'verify', link, user.email)) throw badLink();
    if (!user.emailVerifiedAt) await ctx.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, user.id));
    return reply.send({ ok: true });
  });
}
