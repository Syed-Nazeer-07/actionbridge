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

test.describe('Phase 10 Automation Template Library', () => {
  test('browses 18 templates, filters/searches, previews & dry-run tests, customizes into builder, and passes WCAG AA', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });

    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Phase10 Templates');
    await page.locator('#reg-email').fill(`phase10-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase10StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });

    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Automations' }).click();
    await expect(page).toHaveURL(/\/workflows/);

    // 1. Verify library heading, count badge, and all 8 flagship roadmap templates
    const library = page.getByRole('region', { name: 'Ready-made automations' });
    await expect(library.getByRole('heading', { name: 'Automation template library' })).toBeVisible();
    await expect(library.getByText('18 templates')).toBeVisible();

    for (const name of [
      'Developer assistant',
      'Deployment monitor',
      'Assignment tracker',
      'Meeting assistant',
      'Content creator',
      'Daily productivity',
      'Project tracker',
      'Email organizer',
    ]) {
      await expect(library.getByRole('article', { name, exact: true })).toBeVisible();
    }

    // 2. Expand to all 18 templates and collapse back
    await library.getByRole('button', { name: 'View all 18' }).click();
    await expect(library.locator('article')).toHaveCount(18);
    await library.getByRole('button', { name: 'Show featured' }).click();
    await expect(library.locator('article')).toHaveCount(8);

    // 3. Search & category filters
    const search = library.getByRole('searchbox', { name: 'Search templates' });
    await search.fill('Telegram');
    await expect(library.getByRole('article', { name: 'Deployment monitor', exact: true })).toBeVisible();
    await expect(library.getByRole('article', { name: 'Daily productivity', exact: true })).toBeVisible();
    await expect(library.getByRole('article', { name: 'Developer assistant', exact: true })).toHaveCount(0);

    await search.fill('');
    await library.getByRole('group', { name: 'Template category' }).getByRole('button', { name: 'Operations', exact: true }).click();
    await expect(library.getByRole('article', { name: 'Deployment monitor', exact: true })).toBeVisible();
    await expect(library.getByRole('article', { name: 'Developer assistant', exact: true })).toHaveCount(0);

    await library.getByRole('group', { name: 'Template category' }).getByRole('button', { name: 'All', exact: true }).click();

    // 4. Open Preview & test drawer for Developer assistant
    await library
      .getByRole('article', { name: 'Developer assistant', exact: true })
      .getByRole('button', { name: 'Preview and test Developer assistant' })
      .click();

    const drawer = page.getByRole('dialog', { name: 'Preview template: Developer assistant' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('region', { name: 'Template required connections' })).toContainText('GitHub');
    await expect(drawer.getByRole('region', { name: 'Template required connections' })).toContainText('Todoist');
    await expect(drawer.getByRole('region', { name: 'Template required connections' })).toContainText('Slack');
    await expect(drawer.getByRole('region', { name: 'Template required permissions' })).toBeVisible();
    await expect(drawer.getByRole('region', { name: 'External setup requirements' })).toBeVisible();
    await expect(drawer.getByLabel('Template trigger type')).toHaveValue('webhook_github');

    await drawer.getByLabel('Template custom name').fill('Team Developer Assistant');
    await drawer.getByLabel('Notify Slack Channel channelId').fill('C_ENG_ALERTS');

    await drawer.getByRole('button', { name: 'Run dry-run test' }).click();
    const testResults = drawer.getByRole('region', { name: 'Template test results' });
    await expect(testResults.getByText('0 provider calls')).toBeVisible();
    await expect(testResults.getByText('transformed')).toBeVisible();
    await expect(testResults.getByText('action_not_executed')).toBeVisible();

    await assertAccessible(page, 'Phase 10 Template Preview Drawer (light, 1440px)');

    // 5. Customize in builder carries over name and customized channelId
    await drawer.getByRole('button', { name: 'Customize in builder' }).click();
    await expect(drawer).toBeHidden();
    await expect(page.getByLabel('Automation name')).toHaveValue('Team Developer Assistant');
    await page.getByRole('button', { name: 'Advanced JSON', exact: true }).click();
    await expect(page.locator('#workflow-steps-json')).toHaveValue(/C_ENG_ALERTS/);

    // Return to library for light/dark/mobile WCAG AA checks
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    const discardDialog = page.getByRole('alertdialog');
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(library).toBeVisible();

    await assertAccessible(page, 'Phase 10 Template Library (light, 1440px)');

    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await assertAccessible(page, 'Phase 10 Template Library (dark, 1440px)');

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await assertAccessible(page, 'Phase 10 Template Library (dark, 390px mobile)');
  });
});
