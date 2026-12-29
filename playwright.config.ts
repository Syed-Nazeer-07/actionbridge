import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  retries: 0,
  workers: process.env.CI ? undefined : 2,
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node apps/api/dist/index.js',
      url: 'http://127.0.0.1:4000/health',
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        NODE_ENV: 'test',
        ACTIONBRIDGE_E2E: '1',
        HOST: '127.0.0.1',
        PORT: '4000',
        DATABASE_URL: 'pglite://memory',
        QUEUE_DRIVER: 'memory',
        APP_BASE_URL: 'http://127.0.0.1:3000',
        API_BASE_URL: 'http://127.0.0.1:4000',
        ENCRYPTION_MASTER_KEYS:
          '1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        ENCRYPTION_ACTIVE_KEY_VERSION: '1',
      },
    },
    {
      command: 'npm run start --workspace=@actionbridge/web',
      url: 'http://127.0.0.1:3000/login',
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        NODE_ENV: 'production',
        API_INTERNAL_URL: 'http://127.0.0.1:4000',
      },
    },
  ],
});
