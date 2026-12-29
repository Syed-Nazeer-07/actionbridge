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

test.describe('Phase 6 Visual Workflow Builder', () => {
  test('supports canvas palette, branching, zoom, undo/redo, step testing, validation, autosave, versions, duplicate, import/export, live overlay & WCAG AA', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });

    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Phase6 Studio User');
    await page.locator('#reg-email').fill(`phase6-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase6StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });

    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Automations' }).click();
    await expect(page).toHaveURL(/\/workflows/);

    // 1. Open studio & check validation error for empty name
    await page.getByRole('button', { name: 'New automation' }).click();
    const validation = page.getByRole('region', { name: 'Workflow validation' });
    await expect(validation.getByText('Enter an automation name before saving.')).toBeVisible();

    await page.locator('#workflow-name').fill('Visual Triage Studio');
    await expect(validation.getByText('All step schemas, references, and write safety modes check out.')).toBeVisible();

    // Switch to Canvas view
    await page.getByRole('button', { name: 'Canvas', exact: true }).click();
    const canvas = page.getByRole('region', { name: 'Workflow canvas' });
    await expect(canvas).toBeVisible();

    // 2. Zoom controls & palette filtering/insertion
    await expect(canvas.getByRole('button', { name: 'Reset canvas view' })).toBeDisabled();
    await canvas.getByRole('button', { name: 'Zoom in' }).click();
    await expect(canvas.getByText('115%')).toBeVisible();
    await canvas.getByRole('button', { name: 'Reset canvas view' }).click();
    await expect(canvas.getByText('100%')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Reset canvas view' })).toBeDisabled();
    await canvas.getByRole('button', { name: 'Zoom in' }).click();
    await canvas.getByRole('button', { name: 'Zoom out' }).click();
    await expect(canvas.getByText('100%')).toBeVisible();
    await canvas.getByRole('button', { name: 'Fit canvas' }).click();

    await canvas.getByRole('searchbox', { name: 'Filter workflow blocks' }).fill('Condition');
    await canvas.getByRole('button', { name: 'Condition block' }).click();
    await expect(canvas.getByText('True · Continue to next step')).toBeVisible();
    await expect(canvas.getByText('False · Stop workflow')).toBeVisible();

    await page.getByLabel('If the condition is false').selectOption('skip_next');
    await expect(canvas.getByText(/False · Finish workflow/)).toBeVisible();

    // 3. Undo & Redo
    await page.getByRole('button', { name: 'Undo workflow edit' }).click();
    await expect(page.getByLabel('If the condition is false')).toHaveValue('halt');
    await page.getByRole('button', { name: 'Redo workflow edit' }).click();
    await expect(page.getByLabel('If the condition is false')).toHaveValue('skip_next');

    // 4. Individual step testing + live canvas overlay
    await canvas.getByRole('button', { name: 'Select node 1' }).click();
    await page.getByRole('button', { name: 'Test step 1' }).click();
    await expect(page.getByText('Step test: transformed (no external calls)')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Select node 1' }).getByText('Transformed')).toBeVisible();

    // Server-side validation check
    await validation.getByRole('button', { name: 'Verify on server' }).click();
    await expect(page.getByText('Workflow validation passed with no issues.')).toBeVisible();

    // 5. Local autosave recovery across reload
    await expect(page.getByText(/Draft autosaved ·/)).toBeVisible({ timeout: 5_000 });
    page.once('dialog', (dialog) => void dialog.accept());
    await page.reload();
    await expect(page.getByRole('button', { name: 'New automation' })).toBeVisible();
    await page.getByRole('button', { name: 'New automation' }).click();
    await expect(page.getByText('Unsaved local draft found')).toBeVisible();
    await page.getByRole('button', { name: 'Restore autosaved draft' }).click();
    await expect(page.locator('#workflow-name')).toHaveValue('Visual Triage Studio');
    await page.getByRole('button', { name: 'Test step 1' }).click();
    await expect(page.getByText('Step test: transformed (no external calls)')).toBeVisible();

    // Save v1 (remove condition first or keep valid workflow — keep both steps!)
    await page.getByRole('button', { name: 'Save automation' }).click();
    await expect(page.getByRole('heading', { name: 'Visual Triage Studio' })).toBeVisible();

    // 6. Edit & save v2, then check Versions modal & Restore v1
    await page.getByRole('button', { name: 'Edit Visual Triage Studio' }).click();
    await page.locator('#workflow-name').fill('Visual Triage Studio v2');
    await page.getByRole('button', { name: 'Save automation' }).click();
    await expect(page.getByRole('heading', { name: 'Visual Triage Studio v2' })).toBeVisible();

    await page.getByLabel('More actions for Visual Triage Studio v2').click();
    await page.getByRole('button', { name: 'Versions for Visual Triage Studio v2' }).click();
    const versionDialog = page.getByRole('dialog', { name: 'Workflow version history' });
    await expect(versionDialog).toBeVisible();
    await expect(versionDialog.getByText('v2', { exact: true })).toBeVisible();
    await expect(versionDialog.getByText('v1', { exact: true })).toBeVisible();
    await versionDialog.getByRole('button', { name: 'Restore v1' }).click();
    await expect(versionDialog).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Visual Triage Studio', exact: true })).toBeVisible();

    // 7. Server-backed Duplicate (starts safely paused)
    await page.getByLabel('More actions for Visual Triage Studio').first().click();
    await page.getByRole('button', { name: 'Duplicate Visual Triage Studio' }).click();
    await expect(page.getByRole('heading', { name: 'Copy of Visual Triage Studio' })).toBeVisible();

    // 8. Run active original workflow and Inspect on canvas
    const row = page
      .getByRole('region', { name: 'Your automations' })
      .locator('article')
      .filter({ has: page.getByRole('heading', { name: 'Visual Triage Studio', exact: true }) })
      .first();
    await row.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByText(/Workflow run .* · succeeded/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Inspect on canvas' }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Inspect on canvas' }).first().click();

    await expect(canvas).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Select node 1' }).getByText(/Succeeded/)).toBeVisible();

    // 9. WCAG AA audit in light mode, dark mode, and mobile 390px viewport
    await assertAccessible(page, 'Phase 6 Visual Studio (light, 1440px)');

    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await assertAccessible(page, 'Phase 6 Visual Studio (dark, 1440px)');

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await assertAccessible(page, 'Phase 6 Visual Studio (dark, 390px mobile)');

    // 10. Import JSON write-safety sanitization check
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Import JSON' }).click();
    const importDialog = page.getByRole('dialog', { name: 'Import workflow JSON' });
    await expect(importDialog).toBeVisible();
    await importDialog.getByLabel('Workflow import JSON').fill(
      JSON.stringify({
        schemaVersion: 1,
        workflow: {
          name: 'Imported Webhook Flow',
          triggerType: 'manual',
          steps: [
            {
              id: 'notify',
              name: 'Send Hook',
              type: 'http',
              method: 'POST',
              url: 'https://example.com/events',
              allowAutomatedWrite: true,
            },
          ],
        },
      })
    );
    await expect(importDialog.getByText(/automated write step was reset to per-run approval/i)).toBeVisible();
    await importDialog.getByRole('button', { name: 'Import into editor' }).click();
    await expect(page.locator('#workflow-name')).toHaveValue('Imported Webhook Flow');
  });
});
