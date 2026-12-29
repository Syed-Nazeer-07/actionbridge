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

test.describe('Phase 7 Execution Inspector & Analytics', () => {
  test('renders execution analytics, trends, advanced filters, forensic failure diagnosis, exports, and WCAG AA', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });

    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Phase7 Inspector');
    await page.locator('#reg-email').fill(`phase7-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase7StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });

    const csrf = (await page.context().cookies()).find((c) => c.name === 'ab_csrf')!.value;

    // 1. Trigger a real Tool Explorer call (CONNECTION_NOT_READY on GitHub)
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Try a tool' }).click();
    await expect(page).toHaveURL(/\/explorer/);
    const toolCatalog = page.getByRole('region', { name: 'Tool catalog' });
    await toolCatalog.getByRole('textbox', { name: 'Search tools' }).fill('List GitHub Repositories');
    await toolCatalog.getByRole('button', { name: /github_list_repositories/ }).click();
    await page.getByRole('button', { name: 'Execute Tool' }).click();
    await expect(page.getByText('CONNECTION_NOT_READY')).toBeVisible();

    // 2. Create & run an automation so Automation trends has real workflow run data
    const wfRes = await page.request.post('/api/workflows', {
      headers: { 'X-CSRF-Token': csrf },
      data: {
        name: 'Phase 7 Analytics Sync',
        triggerType: 'manual',
        steps: [
          {
            id: 'fmt',
            name: 'Format',
            type: 'transform',
            outputTemplate: { ok: true },
          },
        ],
      },
    });
    expect(wfRes.ok()).toBe(true);
    const { workflow } = (await wfRes.json()) as { workflow: { id: string } };
    const runRes = await page.request.post(`/api/workflows/${workflow.id}/run`, {
      headers: { 'X-CSRF-Token': csrf },
      data: {},
    });
    expect(runRes.ok()).toBe(true);

    // 3. Navigate to Activity & inspect analytics dashboard
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Activity' }).click();
    await expect(page).toHaveURL(/\/activity/);

    const summaryList = page.getByLabel('Activity summary');
    await expect(summaryList.getByText('Total executions')).toBeVisible();
    await expect(summaryList.getByText('Succeeded')).toBeVisible();
    await expect(summaryList.getByText('Failed')).toBeVisible();
    await expect(summaryList.getByText('Rejected')).toBeVisible();
    await expect(summaryList.getByText('Avg. latency', { exact: true })).toBeVisible();
    await expect(summaryList.getByText('p50 / p95 / p99')).toBeVisible();

    const integrationsCard = page.getByRole('region', { name: 'Most-used integrations' });
    await expect(integrationsCard).toBeVisible();
    await expect(integrationsCard.getByText('GitHub')).toBeVisible();

    const clientsCard = page.getByRole('region', { name: 'Most active AI clients' });
    await expect(clientsCard).toBeVisible();
    await expect(clientsCard.getByText('Tool Explorer')).toBeVisible();

    const trendsCard = page.getByRole('region', { name: 'Execution trends' });
    await expect(trendsCard).toBeVisible();
    await trendsCard.getByRole('button', { name: 'Automation runs' }).click();
    await expect(trendsCard.getByText(/Daily workflow runs \(1 total/)).toBeVisible();
    await trendsCard.getByRole('button', { name: 'All executions' }).click();

    // 4. Filter presets & advanced filters
    await page.getByRole('button', { name: '7d', exact: true }).click();
    await expect(page.getByLabel('From date')).not.toHaveValue('');
    await page.getByLabel('Filter by action type').selectOption('read');
    await page.getByRole('button', { name: 'Errors only' }).click();
    await expect(page.getByRole('button', { name: 'Errors only' })).toHaveAttribute('aria-pressed', 'true');

    // 5. Expand failed execution -> verify forensic inspector & recovery links
    const eventButton = page.getByRole('button', { name: /github_list_repositories/ }).first();
    await expect(eventButton).toBeVisible();
    await eventButton.click();
    await expect(eventButton).toHaveAttribute('aria-expanded', 'true');

    await expect(page.getByRole('region', { name: 'Permission evaluation' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Failure diagnosis and recovery' })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Failure diagnosis and recovery' }).getByRole('link', { name: 'Open Apps' })
    ).toHaveAttribute('href', '/integrations?app=github');
    await expect(page.getByRole('button', { name: 'Copy execution metadata' })).toBeVisible();
    await expect(page.getByText('Secrets redacted').first()).toBeVisible();

    // 6. Complete filtered export endpoints (JSON & CSV)
    const jsonExportPromise = page.waitForResponse(
      (res) => res.url().includes('/api/activity/export') && res.url().includes('format=json') && res.status() === 200
    );
    await page.getByRole('button', { name: 'Export JSON' }).click();
    await jsonExportPromise;

    const csvExportPromise = page.waitForResponse(
      (res) => res.url().includes('/api/activity/export') && res.url().includes('format=csv') && res.status() === 200
    );
    await page.getByRole('button', { name: 'Export CSV' }).click();
    await csvExportPromise;

    // 7. WCAG AA across light, dark, and 390px mobile
    await assertAccessible(page, 'Phase 7 Activity Inspector (light, 1440px)');

    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await assertAccessible(page, 'Phase 7 Activity Inspector (dark, 1440px)');

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await assertAccessible(page, 'Phase 7 Activity Inspector (dark, 390px mobile)');
  });
});
