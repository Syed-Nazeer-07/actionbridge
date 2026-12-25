import { createDatabase, runMigrations, type DatabaseHandle } from '@actionbridge/db';
import { createApiServer, type ApiServerInstance } from '../../apps/api/src/app.js';

export interface TestServerBundle {
  server: ApiServerInstance;
  dbHandle: DatabaseHandle;
  baseUrl: string;
  close: () => Promise<void>;
}

export async function createTestServer(options?: {
  fetchImpl?: typeof fetch;
  remoteFetch?: typeof fetch;
  envOverrides?: Record<string, string>;
  databaseUrl?: string;
  queueDriver?: 'redis' | 'memory';
}): Promise<TestServerBundle> {
  const dbHandle = await createDatabase(options?.databaseUrl ?? 'pglite://memory');
  await runMigrations(dbHandle);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    QUEUE_DRIVER: 'memory',
    ENCRYPTION_MASTER_KEYS:
      '1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef,2:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
    ENCRYPTION_ACTIVE_KEY_VERSION: '1',
    APP_BASE_URL: 'http://127.0.0.1:3000',
    GITHUB_WEBHOOK_SECRET: 'test-github-webhook-secret',
    SLACK_SIGNING_SECRET: 'test-slack-signing-secret',
    GOOGLE_CLIENT_ID: 'test-google-client-id',
    GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
    GITHUB_CLIENT_ID: 'test-github-client-id',
    GITHUB_CLIENT_SECRET: 'test-github-client-secret',
    NOTION_CLIENT_ID: 'test-notion-client-id',
    NOTION_CLIENT_SECRET: 'test-notion-client-secret',
    SLACK_CLIENT_ID: 'test-slack-client-id',
    SLACK_CLIENT_SECRET: 'test-slack-client-secret',
    ...(options?.envOverrides ?? {}),
  };

  const server = await createApiServer({
    dbHandle,
    fetchImpl: options?.fetchImpl,
    remoteFetch: options?.remoteFetch,
    env,
    queueDriver: options?.queueDriver ?? 'memory',
    loggerLevel: 'silent',
  });

  await server.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = server.app.server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    server,
    dbHandle,
    baseUrl,
    close: async () => {
      await server.close();
      await dbHandle.close();
    },
  };
}

export async function registerTestUser(
  baseUrl: string,
  input: { email: string; name: string; password: string }
): Promise<{
  cookie: string;
  csrfToken: string;
  userId: string;
  endpointId: string;
}> {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

  if (!res.ok) {
    throw new Error(`Register failed: ${res.status} ${await res.text()}`);
  }

  const setCookies = res.headers.getSetCookie();
  const sessionPair = setCookies
    .map((c) => c.split(';')[0]!)
    .find((c) => c.startsWith('ab_session='));

  if (!sessionPair) {
    throw new Error('Missing ab_session cookie on register');
  }

  const data = (await res.json()) as {
    user: { id: string };
    csrfToken: string;
    defaultEndpoint: { id: string };
  };

  return {
    cookie: sessionPair,
    csrfToken: data.csrfToken,
    userId: data.user.id,
    endpointId: data.defaultEndpoint.id,
  };
}
