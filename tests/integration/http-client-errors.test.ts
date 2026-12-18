import { describe, expect, it } from 'vitest';
import { createTestServer } from './helpers.js';

describe('HTTP client error semantics', () => {
  it('returns sanitized 400, 413 and 415 errors without leaking submitted values', async () => {
    const bundle = await createTestServer();
    try {
      const app = bundle.server.app;
      const url = '/api/auth/register';
      for (const [contentType, payload, expected] of [
        ['application/json', '{"password":"private-submitted-value"', 400],
        ['application/json', '', 400],
        ['application/xml', '<secret>private-submitted-value</secret>', 415],
        ['application/json', 'x'.repeat(4 * 1024 * 1024 + 1), 413],
      ] as const) {
        const result = await app.inject({ method: 'POST', url, headers: { 'content-type': contentType }, payload });
        expect(result.statusCode).toBe(expected);
        expect(result.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
        expect(result.body).not.toContain('private-submitted-value');
      }
    } finally { await bundle.close(); }
  });

  it('returns 429 with retry information instead of an internal error at the request limit', async () => {
    const bundle = await createTestServer();
    try {
      for (let i = 0; i < 300; i++) {
        const result = await bundle.server.app.inject({ method: 'GET', url: '/metrics' });
        expect(result.statusCode).toBe(200);
      }
      const response = await bundle.server.app.inject({ method: 'GET', url: '/metrics' });
      expect(response.statusCode).toBe(429);
      const error = response.json().error;
      expect(error).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
      expect(error.retryAfterSeconds).toBeGreaterThan(0);
      expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
    } finally { await bundle.close(); }
  });
});
