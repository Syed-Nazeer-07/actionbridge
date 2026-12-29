import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sessions, users, type AppDatabase } from '@actionbridge/db';
import {
  AppError,
  constantTimeEqualStrings,
  generateRandomToken,
  hashToken,
} from '@actionbridge/shared';

export const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_NAME || 'ab_session';
export const CSRF_COOKIE_NAME = 'ab_csrf';

export interface AuthenticatedSession {
  signInMethod: 'google' | 'password';
  user: {
    id: string;
    email: string;
    name: string;
    createdAt: Date;
  };
  session: {
    id: string;
    csrfToken: string;
    expiresAt: Date;
  };
}

export async function createUserSession(
  db: Pick<AppDatabase, 'insert'>,
  userId: string,
  request: FastifyRequest,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ rawToken: string; csrfToken: string; sessionId: string; expiresAt: Date }> {
  const ttlHours = Number(env.SESSION_TTL_HOURS ?? '168');
  const expiresAt = new Date(Date.now() + ttlHours * 3600_000);
  const rawToken = generateRandomToken('ab_sess_', 32);
  const csrfToken = generateRandomToken('', 24);

  const [created] = await db
    .insert(sessions)
    .values({
      userId,
      tokenHash: hashToken(rawToken),
      csrfToken,
      userAgent: typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : null,
      ipAddress: request.ip || null,
      expiresAt,
    })
    .returning({ id: sessions.id });

  return {
    rawToken,
    csrfToken,
    sessionId: created!.id,
    expiresAt,
  };
}

export function setAuthCookies(
  reply: FastifyReply,
  rawToken: string,
  csrfToken: string,
  expiresAt: Date,
  env: NodeJS.ProcessEnv = process.env
): void {
  const isProd = env.NODE_ENV === 'production' && (env.APP_BASE_URL ?? '').startsWith('https://');
  const maxAgeSeconds = Math.max(60, Math.floor((expiresAt.getTime() - Date.now()) / 1000));

  reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: maxAgeSeconds,
  });

  reply.setCookie(CSRF_COOKIE_NAME, csrfToken, {
    path: '/',
    httpOnly: false,
    sameSite: 'lax',
    secure: isProd,
    maxAge: maxAgeSeconds,
  });
}

export function clearAuthCookies(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  reply.clearCookie(CSRF_COOKIE_NAME, { path: '/' });
}

export async function requireSession(
  request: FastifyRequest,
  db: AppDatabase
): Promise<AuthenticatedSession> {
  const rawToken = request.cookies?.[SESSION_COOKIE_NAME];
  if (!rawToken) {
    throw new AppError({
      code: 'UNAUTHORIZED',
      statusCode: 401,
      safeMessage: 'Authentication required. Please sign in.',
    });
  }

  const now = new Date();
  const rows = await db
    .select({
      sessionId: sessions.id,
      csrfToken: sessions.csrfToken,
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
      googleSubject: users.googleSubject,
      userId: users.id,
      email: users.email,
      name: users.name,
      createdAt: users.createdAt,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.tokenHash, hashToken(rawToken)),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, now)
      )
    )
    .limit(1);

  const match = rows[0];
  if (!match) {
    throw new AppError({
      code: 'UNAUTHORIZED',
      statusCode: 401,
      safeMessage: 'Session is invalid, revoked, or expired.',
    });
  }

  // Last-active tracking is informational; avoid delaying concurrent
  // authenticated GETs on a write. The session validity query above always runs.
  const cutoff = new Date(now.getTime() - 60_000);
  if (match.lastSeenAt < cutoff) {
    void db.update(sessions).set({ lastSeenAt: now })
      .where(and(eq(sessions.id, match.sessionId), lt(sessions.lastSeenAt, cutoff)))
      .catch(() => undefined);
  }

  return {
    signInMethod: match.googleSubject ? 'google' : 'password',
    user: {
      id: match.userId,
      email: match.email,
      name: match.name,
      createdAt: match.createdAt,
    },
    session: {
      id: match.sessionId,
      csrfToken: match.csrfToken,
      expiresAt: match.expiresAt,
    },
  };
}

/**
 * Slides an active session's expiration forward when less than half of its
 * configured TTL remains, without touching short-lived test sessions (<= 5 min).
 */
export async function maybeExtendSession(
  db: AppDatabase,
  reply: FastifyReply,
  auth: AuthenticatedSession,
  rawToken: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  if (!rawToken) return false;
  const parsedTtl = Number(env.SESSION_TTL_HOURS ?? '168');
  const ttlHours = Number.isFinite(parsedTtl) && parsedTtl > 0 ? parsedTtl : 168;
  const ttlMs = ttlHours * 3600_000;
  const nowMs = Date.now();
  const remainingMs = auth.session.expiresAt.getTime() - nowMs;
  if (remainingMs <= 5 * 60_000 || remainingMs >= ttlMs / 2) return false;

  const newExpiresAt = new Date(nowMs + ttlMs);
  const updated = await db
    .update(sessions)
    .set({ expiresAt: newExpiresAt })
    .where(and(eq(sessions.id, auth.session.id), isNull(sessions.revokedAt)))
    .returning({ expiresAt: sessions.expiresAt })
    .catch(() => []);
  if (!updated[0]) return false;

  auth.session.expiresAt = updated[0].expiresAt;
  setAuthCookies(reply, rawToken, auth.session.csrfToken, updated[0].expiresAt, env);
  return true;
}

// CORS does not stop a cross-origin HTML form submitting a login request.
export function verifyBrowserOrigin(request: FastifyRequest, allowedOrigins: string[]): void {
  const origin = request.headers.origin;
  if ((origin !== undefined && !allowedOrigins.includes(origin)) ||
      (origin === undefined && request.headers['sec-fetch-site'] === 'cross-site')) {
    throw new AppError({
      code: 'CSRF_INVALID',
      statusCode: 403,
      safeMessage: 'Request origin is not permitted.',
    });
  }
}

export function verifyCsrfRequest(
  request: FastifyRequest,
  session: AuthenticatedSession['session'],
  allowedOrigins: string[]
): void {
  verifyBrowserOrigin(request, allowedOrigins);
  const csrfHeader = request.headers['x-csrf-token'];
  const token = Array.isArray(csrfHeader) ? csrfHeader[0] : csrfHeader;
  if (!token || !constantTimeEqualStrings(token, session.csrfToken)) {
    throw new AppError({
      code: 'CSRF_INVALID',
      statusCode: 403,
      safeMessage: 'Missing or invalid CSRF token.',
    });
  }
}

export function getAllowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const origins = new Set<string>(env.NODE_ENV === 'production' ? [] : [
    'http://127.0.0.1:3000',
    'http://localhost:3000',
    'http://127.0.0.1:4000',
    'http://localhost:4000',
  ]);
  for (const val of [env.APP_BASE_URL, env.API_BASE_URL, ...(env.CORS_ORIGIN ?? '').split(',')]) {
    if (!val?.trim()) continue;
    try {
      const parsed = new URL(val.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') origins.add(parsed.origin);
    } catch {
      // Invalid/non-HTTP origin configuration must never grant browser access.
    }
  }
  return Array.from(origins);
}
