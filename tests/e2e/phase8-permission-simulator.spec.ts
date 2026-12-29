import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function assertAccessible(page: Page, context: string) {
  const report = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(
    report.violations.map((v) => ({
      rule: v.id,
      impact: v.impact,
      elements: v.nodes.map((n) => n.target),
    })),
    context
  ).toEqual([]);
}

test.describe('Phase 8 Permission Profiles & Simulator', () => {
  test('applies reusable profiles, simulates tokens and profiles without side effects, and passes WCAG AA light/dark/mobile', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });

    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Phase8 Owner');
    await page.locator('#reg-email').fill(`phase8-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase8StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });

    const csrf = (await page.context().cookies()).find((c) => c.name === 'ab_csrf')!.value;

    // Enable github_create_issue so Coding assistant simulation resolves to Approval required
    const enableRes = await page.request.patch('/api/mcp/tools/github_create_issue', {
      headers: { 'X-CSRF-Token': csrf },
      data: { enabled: true },
    });
    expect(enableRes.ok()).toBe(true);

    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'AI clients' }).click();
    await expect(page).toHaveURL(/\/mcp/);
    await expect(page.getByRole('heading', { name: 'AI clients' })).toBeVisible();

    // 1. Verify all 6 reusable permission profiles appear and apply cleanly
    const profileGroup = page.getByRole('group', { name: 'Reusable permission profiles' });
    await expect(profileGroup).toBeVisible();
    for (const label of [
      'Research assistant',
      'Coding assistant',
      'Personal assistant',
      'Content creator',
      'Restricted assistant',
      'Custom',
    ]) {
      await expect(profileGroup.locator('article strong').getByText(label, { exact: true })).toBeVisible();
    }

    await profileGroup.getByRole('button', { name: 'Apply Coding assistant' }).click();
    await expect(profileGroup.getByRole('button', { name: /Coding assistant/ }).first()).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    await profileGroup.getByRole('button', { name: 'Apply Restricted assistant' }).click();
    await expect(profileGroup.getByRole('button', { name: /Restricted assistant/ }).first()).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    await profileGroup.getByRole('button', { name: 'Apply Research assistant' }).click();
    await expect(profileGroup.getByRole('button', { name: /Research assistant/ }).first()).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // 2. Mint "Research Bot" token from the Research assistant preset
    await page.locator('#mcp-token-name').fill('Research Bot');
    await page.getByRole('button', { name: 'Create token' }).click();
    await expect(page.getByText('New MCP access token (shown once)')).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss secret' }).click();

    // 3. Simulate Research Bot with live connection checks off
    const simulator = page.getByRole('region', { name: 'Permission simulator' });
    await expect(simulator).toBeVisible();
    await expect(
      simulator.getByText('Simulation only — no external actions are executed and no approvals or logs are created.')
    ).toBeVisible();

    await simulator.getByLabel('Include live app connection checks').uncheck();
    await page.getByRole('button', { name: 'Simulate permissions for Research Bot' }).click();

    const simTable = simulator.getByRole('table', { name: 'Simulated permission decisions' });
    await expect(simTable).toBeVisible();

    const simSearch = simulator.getByLabel('Search simulated actions');
    await simSearch.fill('github_list_repositories');
    await expect(simTable.locator('tbody tr').filter({ hasText: 'github_list_repositories' })).toContainText('Allowed');

    await simSearch.fill('github_create_issue');
    const createIssueRow = simTable.locator('tbody tr').filter({ hasText: 'github_create_issue' });
    await expect(createIssueRow).toContainText('Blocked');
    await expect(createIssueRow).toContainText('TOKEN_SCOPE_INSUFFICIENT');

    // 4. Switch to Coding assistant profile -> read Allowed, write Approval required, gcal_delete_event Blocked
    await simSearch.fill('');
    await simulator.getByLabel('Simulate permissions as').selectOption('profile:coding_assistant');
    await expect(simulator.getByText('Subject: Coding assistant')).toBeVisible();

    await simSearch.fill('github_list_repositories');
    await expect(simTable.locator('tbody tr').filter({ hasText: 'github_list_repositories' })).toContainText('Allowed');

    await simSearch.fill('github_create_issue');
    await expect(simTable.locator('tbody tr').filter({ hasText: 'github_create_issue' })).toContainText('Approval required');

    await simSearch.fill('gcal_delete_event');
    await expect(simTable.locator('tbody tr').filter({ hasText: 'gcal_delete_event' })).toContainText('Blocked');

    // 5. Switch to Restricted assistant -> 0 allowed
    await simSearch.fill('');
    await simulator.getByLabel('Simulate permissions as').selectOption('profile:restricted_assistant');
    await expect(simulator.getByText('Subject: Restricted assistant')).toBeVisible();
    await expect(simulator.getByText('Executes directly').locator('..')).toContainText('0');

    // 6. Re-enable live connection checks on Coding assistant -> PROVIDER_NOT_CONNECTED
    await simulator.getByLabel('Simulate permissions as').selectOption('profile:coding_assistant');
    await simulator.getByLabel('Include live app connection checks').check();
    await expect(simulator.getByText('Subject: Coding assistant')).toBeVisible();
    await simSearch.fill('github_list_repositories');
    const notConnRow = simTable.locator('tbody tr').filter({ hasText: 'github_list_repositories' });
    await expect(notConnRow).toContainText('Blocked');
    await expect(notConnRow).toContainText('PROVIDER_NOT_CONNECTED');

    // 7. WCAG AA checks in light, dark, and 390px mobile
    await assertAccessible(page, 'Phase 8 Permission Simulator (light, 1440px)');

    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await assertAccessible(page, 'Phase 8 Permission Simulator (dark, 1440px)');

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await assertAccessible(page, 'Phase 8 Permission Simulator (dark, 390px mobile)');
  });
});
