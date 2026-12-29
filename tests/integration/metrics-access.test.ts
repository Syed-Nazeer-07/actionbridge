import { describe, expect, it } from 'vitest';
import { createTestServer } from './helpers.js';

const token = 'test-metrics-token';

async function statuses(envOverrides: Record<string, string>) {
  const bundle = await createTestServer({ envOverrides });
  try {
    const get = async (authorization?: string) => {
      const response = await bundle.server.app.inject({
        method: 'GET', url: '/metrics', headers: authorization ? { authorization } : {},
      });
      return response.statusCode;
    };
    return { none: await get(), wrong: await get('Bearer wrong-token'), right: await get(`Bearer ${token}`) };
  } finally {
    await bundle.close();
  }
}

describe('metrics access', () => {
  it('requires the configured token', async () => {
    expect(await statuses({ METRICS_TOKEN: token })).toEqual({ none: 404, wrong: 404, right: 200 });
  });

  it('is closed on a production server without a token', async () => {
    expect(await statuses({ NODE_ENV: 'production', METRICS_TOKEN: '' })).toEqual({ none: 404, wrong: 404, right: 404 });
  });

  it('opens on a production server only with the right token', async () => {
    expect(await statuses({ NODE_ENV: 'production', METRICS_TOKEN: token })).toEqual({ none: 404, wrong: 404, right: 200 });
  });

  it('stays open for local development without a token', async () => {
    expect(await statuses({ NODE_ENV: 'development', METRICS_TOKEN: '' })).toEqual({ none: 200, wrong: 200, right: 200 });
  });
});
