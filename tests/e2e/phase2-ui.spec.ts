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

test.describe('Phase 2 Main Application UI/UX', () => {
  test('supports collapsible persistent sidebar, answers the 4 dashboard questions, and meets WCAG AA across themes and viewports', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });

    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Phase2 UI Operator');
    await page.locator('#reg-email').fill(`phase2-ui-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase2StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();

    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });
    await expect(page.getByRole('region', { name: 'Workspace overview statistics' })).toBeVisible();

    // 1. Quick actions
    const quickActions = page.getByRole('region', { name: 'Quick actions' });
    await expect(quickActions.getByRole('link', { name: 'Connect app' })).toHaveAttribute('href', '/integrations');
    await expect(quickActions.getByRole('link', { name: 'Create automation' })).toHaveAttribute('href', '/workflows');
    await expect(quickActions.getByRole('link', { name: 'Generate client token' })).toHaveAttribute('href', '/mcp');

    // 2. Four-question overview KPIs & separate System health card
    const stats = page.getByRole('region', { name: 'Workspace overview statistics' });
    await expect(stats.getByText('Connected apps')).toBeVisible();
    await expect(stats.getByText('Needs attention')).toBeVisible();
    await expect(stats.getByText('AI activity (month)')).toBeVisible();
    await expect(stats.getByText('System health')).toBeVisible();

    const connectedApps = page.getByRole('region', { name: 'Connected apps' });
    await expect(connectedApps.getByRole('heading', { name: 'No apps connected yet' })).toBeVisible();
    await expect(connectedApps.getByRole('link', { name: 'Open directory' })).toHaveAttribute('href', '/integrations');

    const systemHealth = page.getByRole('region', { name: 'System health' });
    await expect(systemHealth.getByText('API', { exact: true })).toBeVisible();
    await expect(systemHealth.getByText('Database', { exact: true })).toBeVisible();
    await expect(systemHealth.getByText('Queue', { exact: true })).toBeVisible();
    await expect(systemHealth.getByText('Automation worker', { exact: true })).toBeVisible();
    await expect(systemHealth.getByText('Local mode', { exact: true })).toBeVisible();

    await assertAccessible(page, 'Phase 2 Overview (light, expanded sidebar)');

    // 3. Collapsible sidebar + persistence across reload
    const aside = page.locator('aside.ws-desktop-sidebar');
    const expandedBox = await aside.boundingBox();
    expect(expandedBox?.width).toBeGreaterThan(200);

    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(aside).toHaveAttribute('data-collapsed', 'true');
    const collapsedBox = await aside.boundingBox();
    expect(collapsedBox?.width).toBeLessThan(100);

    // Navigation links remain usable while collapsed
    const nav = page.getByRole('navigation', { name: 'Primary Navigation' });
    await nav.getByRole('link', { name: 'Apps', exact: true }).click();
    await expect(page).toHaveURL(/\/integrations$/);
    await nav.getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/);

    await page.reload();
    await expect(page.getByRole('region', { name: 'Workspace overview statistics' })).toBeVisible();
    await expect(aside).toHaveAttribute('data-collapsed', 'true');
    await assertAccessible(page, 'Phase 2 Overview (light, collapsed sidebar)');

    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await expect(aside).not.toHaveAttribute('data-collapsed', 'true');

    // 4. Centralized Notification Centre with real pending approval
    const csrf = (await page.context().cookies()).find((c) => c.name === 'ab_csrf')!.value;
    const wfRes = await page.request.post('/api/workflows', {
      headers: { 'X-CSRF-Token': csrf },
      data: {
        name: 'Notification Centre Check',
        triggerType: 'manual',
        steps: [
          {
            id: 'hook',
            name: 'Send webhook',
            type: 'http',
            method: 'POST',
            url: 'https://example.com/hook',
            body: { ok: true },
            requireRunApproval: true,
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

    await page.getByRole('button', { name: 'Refresh overview' }).click();
    const bell = page.getByRole('button', { name: /Notifications/ });
    await expect(bell).toHaveAccessibleName(/Notifications\s+1\s+active/);
    await bell.click();

    const notifDialog = page.getByRole('dialog', { name: 'Notification centre' });
    await expect(notifDialog).toBeVisible();
    await expect(notifDialog.getByText('Notification Centre Check paused')).toBeVisible();
    await expect(notifDialog.getByRole('link', { name: 'Approvals inbox' })).toHaveAttribute('href', '/approvals');
    await expect(notifDialog.getByRole('link', { name: 'Alert channels' })).toHaveAttribute('href', '/settings');
    await assertAccessible(page, 'Phase 2 Overview (light, Notification Centre open)');

    // Dark mode check with Notification Centre open
    await page.keyboard.press('Escape');
    await expect(notifDialog).toBeHidden();
    await expect(bell).toBeFocused();

    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await bell.click();
    await expect(notifDialog).toBeVisible();
    await assertAccessible(page, 'Phase 2 Overview (dark, Notification Centre open)');
    await page.keyboard.press('Escape');

    // 5. Responsiveness across mobile, laptop, 2K, and 4K monitors
    for (const [width, height] of [
      [390, 844],
      [1280, 800],
      [2560, 1440],
      [3840, 2160],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.getByRole('region', { name: 'Workspace overview statistics' })).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        `Horizontal overflow at ${width}x${height}`
      ).toBe(true);
    }
  });
});
