import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';

// The server side is covered against a fake MCP server in tests/integration; this drives the screens.
test('adds an MCP server, shows its actions and removes it', async ({ page }) => {
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Server Owner');
  await page.locator('#reg-email').fill(`servers-${Date.now()}@actionbridge.dev`);
  await page.locator('#reg-password').fill('E2EStrongPassword123!');
  await page.getByRole('button', { name: 'Create account' }).click();
  // Sign-up is only setup here, and this file runs first, against a cold server.
  await expect(page).toHaveURL(/\/overview/, { timeout: 30_000 });

  const id = 'mcp-records-1a2b';
  let servers: unknown[] = [];
  const sent: unknown[] = [];
  await page.route('**/api/custom-servers', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { servers } });
    sent.push(route.request().postDataJSON());
    servers = [{
      id, name: 'Records', url: 'https://mcp.example.com/mcp', syncedAt: new Date().toISOString(), clientIds: [],
      tools: [{ name: 'mcp_records__lookup', title: 'lookup', description: 'Look up a record', actionType: 'read', changed: true }],
    }];
    return route.fulfill({ status: 201, json: { id } });
  });
  await page.route(`**/api/custom-servers/${id}`, (route) => { servers = []; return route.fulfill({ json: { ok: true } }); });

  await page.goto('/integrations');
  await page.getByRole('button', { name: 'Add server' }).click();
  const add = page.getByRole('dialog', { name: 'Add an MCP server' });
  await add.getByLabel('Name').fill('Records');
  await add.getByLabel('Server address').fill('https://mcp.example.com/mcp');
  await add.getByLabel('Access token (if the server needs one)').fill('secret-token');
  expect((await new AxeBuilder({ page }).include('dialog').analyze()).violations).toEqual([]);
  await add.getByRole('button', { name: 'Connect server' }).click();

  const manage = page.getByRole('dialog', { name: 'Manage Records' });
  await expect(manage.getByText('mcp_records__lookup')).toBeVisible();
  await expect(manage.getByText('changed', { exact: true })).toBeVisible();
  await expect(manage.getByLabel('Replace the token')).toHaveValue('');
  expect(sent).toEqual([{ name: 'Records', url: 'https://mcp.example.com/mcp', token: 'secret-token', tokenIds: [] }]);
  expect((await new AxeBuilder({ page }).include('dialog').analyze()).violations).toEqual([]);

  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await manage.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('button', { name: 'Remove server' }).click();
  await expect(page.getByRole('article', { name: 'Records' })).toHaveCount(0);
});
