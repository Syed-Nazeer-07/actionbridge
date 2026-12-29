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

test.describe('Phase 3 Onboarding & AI Client Connectivity', () => {
  test('guides setup by OS/client, requires real authenticated client activity, reminds on expiring tokens, and passes WCAG AA', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });

    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Phase3 Onboarding');
    await page.locator('#reg-email').fill(`phase3-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase3StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();

    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });
    const setupProgress = page.getByRole('region', { name: 'Getting Started Checklist' }).getByRole('progressbar');
    await expect(setupProgress).toHaveAttribute('aria-valuenow', '0');

    // Navigate to AI clients (/mcp).
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'AI clients', exact: true }).click();
    await expect(page).toHaveURL(/\/mcp$/);
    await expect(page.getByRole('list', { name: 'AI client onboarding progress' })).toBeVisible();

    // Verify OS-specific setup instructions, compatibility docs & new clients (Claude Desktop, Windsurf).
    const connectSection = page.getByRole('region', { name: 'Connect a client' });
    await connectSection.getByRole('button', { name: 'Windows', exact: true }).click();
    await connectSection.getByRole('button', { name: 'Cursor', exact: true }).click();
    await expect(connectSection.getByText('Save as %USERPROFILE%\\.cursor\\mcp.json', { exact: true })).toBeVisible();

    await connectSection.getByRole('button', { name: 'macOS', exact: true }).click();
    await connectSection.getByRole('button', { name: 'Claude Desktop', exact: true }).click();
    await expect(connectSection.getByLabel('Claude Desktop setup')).toContainText('mcp-remote');

    await connectSection.getByRole('button', { name: 'Linux', exact: true }).click();
    await connectSection.getByRole('button', { name: 'Windsurf', exact: true }).click();
    await expect(connectSection.getByText('Save as ~/.codeium/windsurf/mcp_config.json', { exact: true })).toBeVisible();
    await expect(connectSection.getByLabel('Windsurf setup')).toContainText('"serverUrl":');

    // Mint a 7-day token and verify an unused token NEVER falsely shows as Connected.
    await connectSection.getByRole('button', { name: 'Claude Code', exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill('Phase 3 Client');
    await page.getByLabel('Token lifetime').selectOption('7');
    await page.getByRole('button', { name: 'Create token' }).click();

    await expect(page.getByText('New MCP access token (shown once)')).toBeVisible();
    const tokenText = (await page.locator('.ws-notice code').first().innerText()).trim();
    expect(tokenText).toMatch(/^ab_mcp_/);

    await expect(connectSection.getByText('Token ready · Awaiting first call')).toBeVisible();
    await expect(page.getByRole('row', { name: /Phase 3 Client/ }).getByText('Awaiting connection')).toBeVisible();

    const step6 = connectSection.locator('.ws-onboard-step', { hasText: '6. Detect connection' });
    await expect(step6).not.toHaveAttribute('data-state', 'done');

    // Run deterministic diagnostics before client auth.
    await page.getByRole('button', { name: 'Run a connection check' }).click();
    const diagSection = page.getByRole('region', { name: 'Connection check' });
    await expect(diagSection).toBeVisible();
    await expect(diagSection.getByText('Authenticated client activity')).toBeVisible();
    await expect(diagSection.getByText(/Active token exists, but no AI client has authenticated/)).toBeVisible();

    // Overview checklist still treats "Connect your AI client" as incomplete until real auth happens.
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/);
    await expect(page.getByRole('region', { name: 'Getting Started Checklist' }).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');

    // Send a real authenticated MCP initialize handshake using the minted Bearer token.
    const initRes = await page.request.post('http://127.0.0.1:4000/mcp', {
      headers: {
        Authorization: `Bearer ${tokenText}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'phase3-playwright', version: '1.0.0' },
        },
      },
    });
    expect(initRes.status()).toBe(200);

    // Return to AI clients -> live client authentication is now detected honestly.
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'AI clients', exact: true }).click();
    await expect(page).toHaveURL(/\/mcp$/);
    await page.getByRole('button', { name: 'Check connection' }).click();
    await expect(connectSection.getByText('Connected · Phase 3 Client')).toBeVisible();
    await expect(step6).toHaveAttribute('data-state', 'done');
    await expect(page.getByRole('row', { name: /Phase 3 Client/ }).getByText('Connected', { exact: true })).toBeVisible();

    // Overview checklist now reflects the actually connected AI client.
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/);
    await expect(page.getByRole('region', { name: 'Getting Started Checklist' }).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1');

    // Mint a 1-day expiring token on AI clients -> token expiration reminder surfaces on /mcp & Notification Centre.
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'AI clients', exact: true }).click();
    await expect(page).toHaveURL(/\/mcp$/);
    const dismissSecret = page.getByRole('button', { name: 'Dismiss secret' });
    if (await dismissSecret.isVisible()) await dismissSecret.click();

    await page.getByLabel('Name', { exact: true }).fill('Expiring Tomorrow');
    await page.getByLabel('Token lifetime').selectOption('1');
    await page.getByRole('button', { name: 'Create token' }).click();

    await expect(page.getByText('Token lifecycle reminder')).toBeVisible();
    await expect(page.getByRole('row', { name: /Expiring Tomorrow/ }).getByText('Expiring soon')).toBeVisible();

    // Expand guide & run diagnostics so Axe scans the full expanded surface in light and dark mode.
    await connectSection.locator('details summary').last().click();
    await page.getByRole('button', { name: 'Run a connection check' }).click();
    await expect(diagSection).toBeVisible();
    await assertAccessible(page, 'Phase 3 MCP page (light)');

    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await assertAccessible(page, 'Phase 3 MCP page (dark)');

    // Check Notification Centre picks up the expiring token alert.
    const bell = page.getByRole('button', { name: /Notifications/ });
    await bell.click();
    const notifDialog = page.getByRole('dialog', { name: 'Notification centre' });
    await expect(notifDialog.getByText('Expiring Tomorrow expiring soon')).toBeVisible();
    await page.keyboard.press('Escape');

    // Responsive check across mobile, laptop and 2K monitors.
    for (const [width, height] of [
      [390, 844],
      [1280, 800],
      [2560, 1440],
    ] as const) {
      await page.setViewportSize({ width, height });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        `Horizontal overflow at ${width}x${height}`
      ).toBe(true);
    }
  });
});
