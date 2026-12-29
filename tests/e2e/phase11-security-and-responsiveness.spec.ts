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
      summary: v.nodes[0]?.failureSummary,
      elements: v.nodes.slice(0, 5).map((n) => n.target),
    })),
    context
  ).toEqual([]);
}

test.describe('Phase 11 Security, Session Management & Responsiveness', () => {
  test('revokes other device sessions from /settings and fits mobile, 2K, and 4K viewports with zero overflow', async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });

    const email = `phase11-${Date.now()}@actionbridge.dev`;
    const password = 'Phase11StrongPassword123!';

    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Phase11 Operator');
    await page.locator('#reg-email').fill(email);
    await page.locator('#reg-password').fill(password);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });

    const origin = new URL(page.url()).origin;
    const secondContext = await browser.newContext();
    try {
      const secondPage = await secondContext.newPage();
      await secondPage.goto(`${origin}/auth?mode=signin`);
      await secondPage.locator('#login-email').fill(email);
      await secondPage.locator('#login-password').fill(password);
      await secondPage.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(secondPage).toHaveURL(/\/overview$/, { timeout: 15_000 });

      // Navigate to Settings in primary context and verify 2 active sessions
      await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Settings' }).click();
      await expect(page).toHaveURL(/\/settings/);
      await expect(page.getByText('2 active')).toBeVisible();

      await assertAccessible(page, 'Phase 11 Settings 2 sessions (light, 1440px)');

      await page.getByRole('button', { name: 'Sign out other devices' }).click();
      const confirmDialog = page.getByRole('alertdialog');
      await expect(confirmDialog).toBeVisible();
      await confirmDialog.getByRole('button', { name: 'Sign out others', exact: true }).click();

      await expect(page.getByText('1 active')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Sign out other devices' })).toHaveCount(0);

      // Verify second device context is immediately unauthenticated
      const secondMe = await secondContext.request.get(`${origin}/api/auth/me?view=identity`);
      expect(secondMe.status()).toBe(401);

      await page.getByRole('button', { name: 'Toggle theme' }).click();
      await expect(page.locator('html')).toHaveClass(/dark/);
      await assertAccessible(page, 'Phase 11 Settings (dark, 1440px)');
    } finally {
      await secondContext.close();
    }

    // Responsive sweep across mobile (390x844), 2K (2560x1440), and 4K (3840x2160)
    const routes = [
      { path: '/overview', heading: 'Home' },
      { path: '/integrations', heading: 'Apps' },
      { path: '/mcp', heading: 'AI clients' },
      { path: '/workflows', heading: 'Automations' },
      { path: '/approvals', heading: 'Approvals' },
      { path: '/activity', heading: 'Activity' },
      { path: '/settings', heading: 'Settings' },
    ];
    const viewports = [
      { width: 390, height: 844, label: 'mobile 390x844' },
      { width: 2560, height: 1440, label: '2K 2560x1440' },
      { width: 3840, height: 2160, label: '4K 3840x2160' },
    ];

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const route of routes) {
        await page.goto(route.path);
        await expect(page.getByRole('heading', { name: route.heading, exact: true })).toBeVisible();
        const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
        expect(fits, `${route.path} overflowed at ${vp.label}`).toBe(true);
      }
    }
  });
});
