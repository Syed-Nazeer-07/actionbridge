import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { createDatabase, runMigrations, type DatabaseHandle } from '@actionbridge/db';
import { ToolExecutionEngine } from '@actionbridge/mcp-server/execution-engine';
import { createDefaultProviderRegistry, TokenManager } from '@actionbridge/providers';
import { AppError, parseKeyringFromEnv, toSafeErrorPayload } from '@actionbridge/shared';
import { expirePendingApprovals, WorkflowEngine } from '@actionbridge/workflows';
import { getAllowedOrigins } from './auth.js';
import type { ApiContext, QueueCheckResult, WorkerHealthDetail } from './context.js';
import { MetricsCollector } from './metrics.js';
import { registerActivityRoutes } from './routes/activity.js';
import { registerApprovalRoutes } from './routes/approvals.js';
import { registerCustomServerRoutes } from './routes/custom-servers.js';
import { redactHookUrl, registerIncomingWebhookRoutes } from './incoming-webhooks.js';
import { registerHttpKeyRoutes } from './routes/http-keys.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { registerAccountRecoveryRoutes } from './routes/account-recovery.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerGoogleSigninRoutes } from './routes/google-signin.js';
import { registerHealthRoutes } from './routes/health.js';
import { AttemptLimit } from './attempt-limit.js';
import { registerIntegrationRoutes } from './routes/integrations.js';
import { registerMcpRoutes } from './routes/mcp.js';
import { registerToolRoutes } from './routes/tools.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { registerWorkspaceRoutes } from './routes/workspace.js';
import { registerWorkflowRoutes } from './routes/workflows.js';

export interface CreateApiServerOptions {
  dbHandle?: DatabaseHandle;
  fetchImpl?: typeof fetch;
  /** Tests only: how to reach an account's own MCP servers. */
  remoteFetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  queueDriver?: 'redis' | 'memory';
  loggerLevel?: string;
}

export interface ApiServerInstance {
  app: FastifyInstance;
  ctx: ApiContext;
  close: () => Promise<void>;
}

export async function createApiServer(
  options: CreateApiServerOptions = {}
): Promise<ApiServerInstance> {
  const startedAtMs = Date.now();
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const queueDriver =
    options.queueDriver ?? (env.QUEUE_DRIVER === 'memory' ? 'memory' : 'redis');

  const redisConn = queueDriver === 'redis' ? new Redis(env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: true,
    connectTimeout: 2000,
  }) : null;
  // Redis affects worker dispatch and health reporting. HTTP startup only
  // needs the database, which persists workflow runs for durable dispatch.
  redisConn?.on('error', () => undefined);
  void redisConn?.connect().catch(() => undefined);

  // Overlap CPU-side keyring/registry setup with asynchronous DB initialization.
  const dbInitPromise = (async () => {
    const dbHandle = options.dbHandle ?? (await createDatabase(env.DATABASE_URL));
    try {
      if (!options.dbHandle) {
        await runMigrations(dbHandle, { requireLedger: env.ACTIONBRIDGE_PRIVATE_SCHEMA === '1' });
      }
      return dbHandle;
    } catch (error) {
      if (!options.dbHandle) {
        await dbHandle.close().catch(() => undefined);
      }
      throw error;
    }
  })();

  let keyring: ReturnType<typeof parseKeyringFromEnv>;
  let registry: ReturnType<typeof createDefaultProviderRegistry>;
  try {
    keyring = parseKeyringFromEnv(env);
    registry = createDefaultProviderRegistry();
  } catch (error) {
    redisConn?.disconnect();
    const handle = await dbInitPromise.catch(() => null);
    if (handle && !options.dbHandle) {
      await handle.close().catch(() => undefined);
    }
    throw error;
  }

  let dbHandle: DatabaseHandle;
  try {
    dbHandle = await dbInitPromise;
  } catch (error) {
    redisConn?.disconnect();
    throw error;
  }

  const tokenManager = new TokenManager({ keyring, fetchImpl, env });
  const toolEngine = new ToolExecutionEngine({
    db: dbHandle.db,
    registry,
    keyring,
    tokenManager,
    fetchImpl,
    remoteFetch: options.remoteFetch,
    env,
  });
  const workflowEngine = new WorkflowEngine({
    db: dbHandle.db,
    toolEngine,
  });
  const metrics = new MetricsCollector();

  let dynamicPortBaseUrl: string | null = null;

  const checkWorkerHealth = async (): Promise<WorkerHealthDetail> => {
    if (!redisConn) {
      return {
        status: 'local',
        ok: true,
        lastHeartbeatAt: null,
        lastDispatchAt: null,
        lastScheduleAt: null,
        heartbeatAgeMs: null,
        restarts: 0,
      };
    }
    try {
      const raw = await redisConn.get('actionbridge:automation:v1');
      if (!raw) {
        return {
          status: 'offline',
          ok: false,
          lastHeartbeatAt: null,
          lastDispatchAt: null,
          lastScheduleAt: null,
          heartbeatAgeMs: null,
          restarts: 0,
        };
      }
      const pulse = JSON.parse(raw) as Record<string, unknown>;
      const now = Date.now();
      const validTime = (t: unknown): t is number => typeof t === 'number' && Number.isFinite(t) && t > 0;
      const fresh = (t: unknown, ms: number) => validTime(t) && t <= now + 5000 && now - t < ms;
      const toIso = (t: unknown) => (validTime(t) ? new Date(t).toISOString() : null);
      const restarts =
        typeof pulse.restarts === 'number' && Number.isInteger(pulse.restarts) && pulse.restarts >= 0
          ? pulse.restarts
          : 0;
      const heartbeatAgeMs = validTime(pulse.now) ? Math.max(0, now - pulse.now) : null;
      const lastHeartbeatAt = toIso(pulse.now);
      const lastDispatchAt = toIso(pulse.dispatch);
      const lastScheduleAt = toIso(pulse.schedule);

      if (!fresh(pulse.now, 25_000)) {
        return { status: 'offline', ok: false, lastHeartbeatAt, lastDispatchAt, lastScheduleAt, heartbeatAgeMs, restarts };
      }
      const loopsHealthy = fresh(pulse.dispatch, 25_000) && fresh(pulse.schedule, 75_000);
      return {
        status: loopsHealthy ? 'healthy' : 'delayed',
        ok: loopsHealthy,
        lastHeartbeatAt,
        lastDispatchAt,
        lastScheduleAt,
        heartbeatAgeMs,
        restarts,
      };
    } catch {
      return {
        status: 'offline',
        ok: false,
        lastHeartbeatAt: null,
        lastDispatchAt: null,
        lastScheduleAt: null,
        heartbeatAgeMs: null,
        restarts: 0,
      };
    }
  };

  const ctx: ApiContext = {
    signups: new AttemptLimit(Number(env.SIGNUP_HOURLY_LIMIT) || 100, 60 * 60_000,
      'Too many new accounts right now. Try again later.'),
    dbHandle,
    db: dbHandle.db,
    registry,
    keyring,
    tokenManager,
    toolEngine,
    workflowEngine,
    metrics,
    fetchImpl,
    remoteFetch: options.remoteFetch,
    env,
    startedAtMs,
    getApiBaseUrl: () =>
      (dynamicPortBaseUrl ?? env.API_BASE_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, ''),
    getAppBaseUrl: () => (env.APP_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, ''),
    dispatchWorkflowRun: async ({ runId, dispatchGeneration, maxAttempts, backoffMs }) => {
      // The persisted workflow run is the durable dispatch record. Redis mode
      // never runs provider actions in the API process. The worker polls the DB.
      if (queueDriver === 'redis') return;

      // Synchronous execution is deliberately confined to local/test memory mode.
      const attempts = maxAttempts ?? 3;
      const baseDelay = Math.min(backoffMs ?? 50, 250);
      for (let i = 1; i <= attempts; i++) {
        const res = await workflowEngine.executeRun(runId, dispatchGeneration ?? 0);
        if (res.status !== 'retrying') return;
        await new Promise((resolve) => setTimeout(resolve, baseDelay * 2 ** (i - 1)));
      }
    },
    automationHealth: async () => (await checkWorkerHealth()).status,
    checkWorkerHealth,
    checkQueueHealth: async (): Promise<QueueCheckResult> => {
      if (queueDriver === 'memory') {
        return { driver: 'memory', ok: true, latencyMs: 0 };
      }
      if (!redisConn) {
        return { driver: 'redis', ok: false, error: 'Redis client not created' };
      }
      const started = Date.now();
      try {
        await redisConn.ping();
        return { driver: 'redis', ok: true, latencyMs: Date.now() - started };
      } catch (err) {
        return {
          driver: 'redis',
          ok: false,
          latencyMs: Date.now() - started,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };

  const app = Fastify({
    trustProxy: true,
    bodyLimit: 4 * 1024 * 1024,
    logger: {
      serializers: { req(request: { method?:string; url?:string; headers?: Record<string, unknown> }) {
        // A count only, never the addresses: it shows how many proxies sit in front of this service.
        const forwarded = request.headers?.['x-forwarded-for'];
        return { method:request.method, url:redactHookUrl(request.url), forwardedHops: typeof forwarded === 'string' ? forwarded.split(',').length : 0 };
      } },
      level: options.loggerLevel ?? env.LOG_LEVEL ?? (env.NODE_ENV === 'test' ? 'silent' : 'info'),
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["x-csrf-token"]',
          '*.password',
          '*.accessToken',
          '*.refreshToken',
          '*.plainToken',
        ],
        censor: '[REDACTED]',
      },
    },
  });

  // A default for all application, OAuth and protocol responses, including
  // validation failures. Public discovery/status endpoints set their own policy.
  app.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0]!;
    if (/^\/(?:api|oauth|mcp)(?:\/|$)/.test(path)) {
      reply.header('Cache-Control', 'private, no-store');
      reply.header('Pragma', 'no-cache');
      reply.header('Referrer-Policy', 'no-referrer');
    }
  });

  // Update dynamic base URL when listening on ephemeral test ports
  app.addHook('onListen', async () => {
    const addr = app.server.address();
    if (addr && typeof addr === 'object' && !env.API_BASE_URL) {
      dynamicPortBaseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_req, body, done) => {
      try {
        const params = new URLSearchParams(String(body));
        const obj: Record<string, string> = Object.create(null);
        for (const [k, v] of params.entries()) {
          if (Object.hasOwn(obj, k)) {
            return done(new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Duplicate form parameters are not permitted.' }));
          }
          obj[k] = v;
        }
        done(null, obj);
      } catch (err) {
        done(err as Error);
      }
    }
  );

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });

  const allowedOrigins = getAllowedOrigins(env);
  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin || allowedOrigins.includes(origin)) {
        cb(null, true);
      } else {
        cb(null, false);
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Authorization',
      'Content-Type',
      'Accept',
      'X-CSRF-Token',
      'Mcp-Session-Id',
      'MCP-Protocol-Version',
      'Last-Event-ID',
    ],
    exposedHeaders: ['Mcp-Session-Id', 'WWW-Authenticate'],
  });

  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    // The browser suite proxies every independent context through one loopback IP.
    // Give each signed-in test session its own budget, keeping the same limits.
    ...(env.NODE_ENV === 'test' && env.DATABASE_URL === 'pglite://memory' &&
      env.ACTIONBRIDGE_E2E === '1' && env.HOST === '127.0.0.1' ? {
        keyGenerator: (req: import('fastify').FastifyRequest) =>
          req.ip + ':' + (req.cookies?.ab_csrf ?? 'anonymous'),
      } : {}),
    max: 300,
    timeWindow: '1 minute',
    errorResponseBuilder: (_request, limit) => new AppError({
      code: limit.ban ? 'FORBIDDEN' : 'RATE_LIMITED',
      statusCode: limit.statusCode,
      safeMessage: limit.ban ? 'Request blocked.' : 'Too many requests. Try again later.',
      retryable: !limit.ban,
      retryAfterSeconds: Math.max(1, Math.ceil(limit.ttl / 1000)),
    }),
  });

  app.addHook('onResponse', async (request, reply) => {
    // Never label counters with arbitrary request paths or path parameters.
    const route = request.is404 ? 'unmatched' : request.routeOptions.url ?? 'unmatched';
    ctx.metrics.incHttp(request.method, route, reply.statusCode);
    ctx.metrics.recordLatency(request.method, route, reply.elapsedTime);
  });

  app.setErrorHandler((err, request, reply) => {
    // Parser errors are client failures, not internal errors. Do not return
    // parser diagnostics: malformed JSON may contain submitted credentials.
    const parserErrors: Record<string, { status: number; message: string }> = {
      FST_ERR_CTP_INVALID_JSON_BODY: { status: 400, message: 'Request body must be valid JSON.' },
      FST_ERR_CTP_EMPTY_JSON_BODY: { status: 400, message: 'A JSON request body is required.' },
      FST_ERR_CTP_INVALID_CONTENT_LENGTH: { status: 400, message: 'Invalid request content length.' },
      FST_ERR_CTP_INVALID_MEDIA_TYPE: { status: 415, message: 'Unsupported request content type.' },
      FST_ERR_CTP_BODY_TOO_LARGE: { status: 413, message: 'Request body is too large.' },
      FST_ERR_VALIDATION: { status: 400, message: 'Request validation failed.' },
    };
    const errorCode = typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string'
      ? err.code : undefined;
    const parser = !(err instanceof AppError) && errorCode && Object.hasOwn(parserErrors, errorCode)
      ? parserErrors[errorCode] : undefined;
    const safe = toSafeErrorPayload(parser
      ? new AppError({ code: 'VALIDATION_ERROR', statusCode: parser.status, safeMessage: parser.message })
      : err);
    if (safe.statusCode >= 500) {
      // Driver/provider exceptions can include SQL arguments, request bodies or
      // upstream secrets. Record safe classification, never the raw exception.
      request.log.error({ errorCode: safe.body.error.code, statusCode: safe.statusCode }, 'API request failed');
    }
    return reply.code(safe.statusCode).send(safe.body);
  });

  if (queueDriver === 'memory') {
    let sweep: Promise<void> | undefined;
    const timer = setInterval(() => {
      sweep ??= expirePendingApprovals(ctx.db)
        .catch(() => { app.log.warn('Workflow approval expiry deferred'); })
        .finally(() => { sweep = undefined; });
    }, 5000);
    timer.unref();
    app.addHook('onClose', async () => {
      clearInterval(timer);
      await sweep;
    });
  }

  await registerHealthRoutes(app, ctx);
  await registerAuthRoutes(app, ctx);
  await registerGoogleSigninRoutes(app, ctx);
  await registerIntegrationRoutes(app, ctx);
  await registerCustomServerRoutes(app, ctx);
  await registerIncomingWebhookRoutes(app, ctx);
  await registerHttpKeyRoutes(app, ctx);
  await registerNotificationRoutes(app, ctx);
  await registerAccountRecoveryRoutes(app, ctx);
  await registerMcpRoutes(app, ctx);
  await registerToolRoutes(app, ctx);
  await registerApprovalRoutes(app, ctx);
  await registerActivityRoutes(app, ctx);
  await registerWorkspaceRoutes(app, ctx);
  await registerWorkflowRoutes(app, ctx);
  await registerWebhookRoutes(app, ctx);

  return {
    app,
    ctx,
    close: async () => {
      await app.close().catch(() => undefined);
      if (redisConn) await redisConn.quit().catch(() => undefined);
      if (!options.dbHandle) {
        await dbHandle.close().catch(() => undefined);
      }
    },
  };
}
