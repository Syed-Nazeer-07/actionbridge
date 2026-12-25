import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';

// The whole path against the real API. The write waits for approval, so nothing leaves the machine.
test('builds an automation that an incoming call starts and that asks before sending', async ({ page }) => {
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Hook Owner');
  await page.locator('#reg-email').fill(`hooks-${Date.now()}@actionbridge.dev`);
  await page.locator('#reg-password').fill('E2EStrongPassword123!');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/overview/, { timeout: 30_000 });

  await page.goto('/workflows');
  await page.getByRole('button', { name: 'New automation' }).click();
  await page.locator('#workflow-name').fill('Forward a message');
  await page.locator('#workflow-trigger-type').selectOption('webhook_incoming');
  await page.getByRole('button', { name: 'Remove step 1' }).click();
  await page.getByRole('button', { name: 'Add API call' }).click();
  await page.getByLabel('Step 1 method').selectOption('POST');
  await page.getByLabel('Step 1 URL').fill('https://api.example.com/messages');
  await page.getByLabel('Step 1 body', { exact: true }).fill('{"text": "{{trigger.message}}"}');
  await page.getByLabel('Step 1 write authorization').selectOption('each_run');

  await page.getByRole('checkbox', { name: 'Send a saved API key' }).check();
  await page.getByLabel('Header value').fill('Bearer e2e-test-key');
  await page.getByRole('button', { name: 'Save key for api.example.com' }).click();
  await expect(page.getByText('A key for api.example.com is saved and sent as Authorization.')).toBeVisible();
  // Saving a key is not a change of consent.
  await expect(page.getByLabel('Step 1 write authorization')).toHaveValue('each_run');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Save automation' }).click();
  const setup = page.getByRole('region', { name: 'Web address' });
  await setup.getByRole('button', { name: 'Create address' }).click();
  const address = await setup.getByLabel('Your address, shown once').inputValue();
  expect(address).toContain('/api/hooks/');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const delivery = await page.request.post(address, { data: { message: 'Hello from outside' } });
  expect(delivery.status()).toBe(202);
  await page.goto('/approvals');
  await expect(page.getByText('POST https://api.example.com/messages').first()).toBeVisible();
  await expect(page.getByText('Hello from outside').first()).toBeVisible();
});
