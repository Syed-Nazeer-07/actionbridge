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

test.describe('Phase 9 Integration Marketplace', () => {
  test('supports 29 apps / 211 actions, capability search, usability & auth filters, drawer details, and WCAG AA', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });

    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Phase9 Marketplace');
    await page.locator('#reg-email').fill(`phase9-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase9StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });

    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Apps', exact: true }).click();
    await expect(page).toHaveURL(/\/integrations/);

    // 1. Summary strip shows 29 apps and 211 actions
    const summary = page.getByRole('region', { name: 'Integration directory summary' });
    await expect(summary).toBeVisible();
    await expect(summary.getByText('Total apps').locator('..')).toContainText('29');
    await expect(summary.getByText('Total actions').locator('..')).toContainText('211');

    // 2. Capability search across tool titles/descriptions
    const search = page.getByRole('searchbox', { name: 'Search apps' });
    await search.fill('pipeline');
    await expect(page.getByRole('article', { name: 'GitLab', exact: true })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Spotify', exact: true })).toHaveCount(0);

    await search.fill('playlist');
    await expect(page.getByRole('article', { name: 'YouTube', exact: true })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Spotify', exact: true })).toBeVisible();

    await search.fill('database');
    await expect(page.getByRole('article', { name: 'Supabase', exact: true })).toBeVisible();

    // 3. Usability & auth method filters
    await search.fill('');
    await page.getByLabel('Connection filter').selectOption('ready');
    await expect(page.getByRole('article', { name: 'Supabase', exact: true })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Spotify', exact: true })).toHaveCount(0);

    await page.getByLabel('Connection filter').selectOption('setup_required');
    await expect(page.getByRole('article', { name: 'Spotify', exact: true })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Supabase', exact: true })).toHaveCount(0);

    await page.getByLabel('Connection filter').selectOption('all');
    await page.getByLabel('Auth method filter').selectOption('token');
    await expect(page.getByRole('article', { name: 'Render', exact: true })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Dropbox', exact: true })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Zoom', exact: true })).toHaveCount(0);

    await page.getByLabel('Auth method filter').selectOption('oauth');
    await expect(page.getByRole('article', { name: 'Zoom', exact: true })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Render', exact: true })).toHaveCount(0);

    await page.getByLabel('Auth method filter').selectOption('all');

    // 4. Inspect Supabase drawer (ready token provider)
    await page.getByRole('article', { name: 'Supabase', exact: true }).getByRole('button', { name: 'Connect Supabase' }).click();
    const supaDrawer = page.getByRole('dialog', { name: 'Connect Supabase' });
    await expect(supaDrawer).toBeVisible();
    await expect(supaDrawer.getByRole('region', { name: 'Availability and configuration' })).toContainText('Ready to connect');
    await expect(supaDrawer.getByRole('region', { name: 'Required permissions' })).toContainText('supabase:catalog');
    await supaDrawer.getByRole('button', { name: 'Inspect capabilities & scopes' }).click();
    await expect(supaDrawer.getByText('supabase_list_projects', { exact: true })).toBeVisible();
    await expect(supaDrawer.getByText('supabase_pause_project', { exact: true })).toBeVisible();
    await expect(supaDrawer.getByLabel('Official Token / API Key')).toBeVisible();
    await supaDrawer.getByRole('button', { name: 'Close' }).click();

    // 5. Inspect Spotify drawer (setup_required OAuth provider)
    await page.getByRole('article', { name: 'Spotify', exact: true }).getByRole('button', { name: 'Details Spotify' }).click();
    const spotifyDrawer = page.getByRole('dialog', { name: 'Connect Spotify' });
    await expect(spotifyDrawer).toBeVisible();
    await expect(spotifyDrawer.getByText('Setup required', { exact: true })).toBeVisible();
    await expect(spotifyDrawer.getByRole('region', { name: 'Availability and configuration' })).toContainText('SPOTIFY_CLIENT_ID');
    await expect(spotifyDrawer.getByRole('region', { name: 'Availability and configuration' })).toContainText('SPOTIFY_CLIENT_SECRET');
    await expect(spotifyDrawer.getByRole('button', { name: 'OAuth unavailable' })).toBeDisabled();
    await spotifyDrawer.getByRole('button', { name: 'Close' }).click();

    // 6. WCAG AA across light, dark, and 390px mobile
    await assertAccessible(page, 'Phase 9 Marketplace (light, 1440px)');

    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await assertAccessible(page, 'Phase 9 Marketplace (dark, 1440px)');

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await assertAccessible(page, 'Phase 9 Marketplace (dark, 390px mobile)');
  });
});
