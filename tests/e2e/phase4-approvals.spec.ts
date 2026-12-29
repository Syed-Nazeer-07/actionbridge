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

test.describe('Phase 4 Approval System Improvements', () => {
  test('renders rich approval details, approved vs executed states, deep-links, receipts, irreversible warnings, and WCAG AA', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });

    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Phase4 Approvals');
    await page.locator('#reg-email').fill(`phase4-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase4StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });

    const pendingDestructiveId = '11111111-1111-4111-8111-111111111111';
    const approvedAwaitingId = '22222222-2222-4222-8222-222222222222';
    const executedId = '33333333-3333-4333-8333-333333333333';
    const nowIso = new Date().toISOString();
    const futureIso = new Date(Date.now() + 9 * 60_000).toISOString();

    const makeItem = (overrides: Record<string, unknown>) => ({
      id: pendingDestructiveId,
      provider: 'google-calendar',
      toolName: 'gcal_delete_event',
      riskLevel: 'destructive',
      summary: 'Delete calendar event evt-99 from primary',
      argumentsPreview: { calendarId: 'primary', eventId: 'evt-99' },
      status: 'pending',
      requestedBySource: 'mcp',
      createdAt: nowIso,
      expiresAt: futureIso,
      directPath: `/approvals?request=${overrides.id ?? pendingDestructiveId}`,
      client: { id: 'tok-1', name: 'Cursor Laptop', source: 'mcp', tokenPrefix: 'ab_mcp_cur' },
      account: {
        provider: 'google-calendar',
        displayName: 'Google Calendar',
        externalAccountName: 'Alice Primary',
        externalAccountEmail: 'alice@example.com',
        connectionStatus: 'connected',
      },
      operation: {
        toolName: 'gcal_delete_event',
        title: 'Delete Google Calendar Event',
        description: 'Delete an event from Google Calendar.',
        riskLevel: 'destructive',
        irreversible: true,
        irreversibilityWarning:
          'Irreversible destructive action: deleted or permanently removed data in the external app cannot be undone by ActionBridge.',
      },
      destination: 'primary',
      requestedPermissions: ['https://www.googleapis.com/auth/calendar.events'],
      expectedConsequences: 'Executes Delete Google Calendar Event against primary. Permanent changes cannot be undone.',
      executionStatus: 'awaiting_review',
      receipt: null,
      timeline: [
        {
          stage: 'requested',
          label: 'Requested',
          at: nowIso,
          detail: 'Requested via MCP client',
        },
      ],
      ...overrides,
    });

    const approvedItem = makeItem({
      id: approvedAwaitingId,
      provider: 'github',
      toolName: 'github_create_issue',
      riskLevel: 'write',
      summary: 'Create GitHub issue "Release checklist" in acme/demo',
      argumentsPreview: { owner: 'acme', repo: 'demo', title: 'Release checklist' },
      status: 'approved',
      executionStatus: 'approved_awaiting_client_retry',
      client: { id: 'tok-2', name: 'Claude Code CLI', source: 'mcp', tokenPrefix: 'ab_mcp_cld' },
      account: {
        provider: 'github',
        displayName: 'GitHub',
        externalAccountName: 'alice-gh',
        externalAccountEmail: null,
        connectionStatus: 'connected',
      },
      operation: {
        toolName: 'github_create_issue',
        title: 'Create GitHub Issue',
        description: 'Create a new issue in GitHub.',
        riskLevel: 'write',
        irreversible: false,
        irreversibilityWarning: null,
      },
      destination: 'acme/demo',
      requestedPermissions: ['repo'],
      expectedConsequences: 'Executes Create GitHub Issue on acme/demo once when the client retries with this single-use approval.',
      decidedAt: nowIso,
      timeline: [
        { stage: 'requested', label: 'Requested', at: nowIso, detail: 'Requested via MCP client' },
        { stage: 'decided', label: 'Approved once', at: nowIso, detail: 'Single-use authorization granted.' },
      ],
    });

    const executedItem = makeItem({
      id: executedId,
      provider: 'github',
      toolName: 'github_create_issue',
      riskLevel: 'write',
      summary: 'Create GitHub issue "Ship v2" in acme/demo',
      argumentsPreview: { owner: 'acme', repo: 'demo', title: 'Ship v2' },
      status: 'consumed',
      executionStatus: 'executed_succeeded',
      client: { id: 'tok-2', name: 'Claude Code CLI', source: 'mcp', tokenPrefix: 'ab_mcp_cld' },
      account: {
        provider: 'github',
        displayName: 'GitHub',
        externalAccountName: 'alice-gh',
        externalAccountEmail: null,
        connectionStatus: 'connected',
      },
      operation: {
        toolName: 'github_create_issue',
        title: 'Create GitHub Issue',
        description: 'Create a new issue in GitHub.',
        riskLevel: 'write',
        irreversible: false,
        irreversibilityWarning: null,
      },
      destination: 'acme/demo',
      requestedPermissions: ['repo'],
      expectedConsequences: 'Executes Create GitHub Issue on acme/demo.',
      decidedAt: nowIso,
      consumedAt: nowIso,
      receipt: {
        executionLogId: '44444444-4444-4444-8444-444444444444',
        status: 'success',
        executedAt: nowIso,
        durationMs: 142,
        correlationId: 'corr-phase4-42',
        errorCode: null,
        safeErrorMessage: null,
        outputPreview: { issueNumber: 42, url: 'https://github.com/acme/demo/issues/42' },
        resourceLinks: [{ label: 'Open resource', url: 'https://github.com/acme/demo/issues/42' }],
      },
      timeline: [
        { stage: 'requested', label: 'Requested', at: nowIso, detail: 'Requested via MCP client' },
        { stage: 'decided', label: 'Approved once', at: nowIso, detail: 'Single-use authorization granted.' },
        { stage: 'executed', label: 'Executed', at: nowIso, detail: 'Completed in 142 ms' },
      ],
    });

    const pendingItem = makeItem({});
    let clientExecutedApprovedItem = false;

    await page.route('**/api/approvals/live', (route) =>
      route.fulfill({
        json: {
          pendingActions: 1,
          approvedActions: clientExecutedApprovedItem ? 0 : 1,
          pendingWorkflows: 0,
          digest: clientExecutedApprovedItem ? '1:0:0:executed' : '1:1:0:initial',
        },
      })
    );

    await page.route(`**/api/approvals/${approvedAwaitingId}`, (route) =>
      route.fulfill({
        json: {
          kind: 'action',
          approval: clientExecutedApprovedItem ? { ...executedItem, id: approvedAwaitingId } : approvedItem,
        },
      })
    );

    await page.route('**/api/approvals?*', (route) => {
      const url = new URL(route.request().url());
      const st = url.searchParams.get('status') ?? 'pending';
      if (st === 'pending') {
        return route.fulfill({ json: { approvals: [pendingItem], workflowApprovals: [], next: null } });
      }
      if (st === 'approved') {
        return route.fulfill({
          json: { approvals: clientExecutedApprovedItem ? [] : [approvedItem], workflowApprovals: [], next: null },
        });
      }
      if (st === 'consumed') {
        return route.fulfill({ json: { approvals: [executedItem], workflowApprovals: [], next: null } });
      }
      if (st === 'history') {
        return route.fulfill({
          json: { approvals: [executedItem, approvedItem], workflowApprovals: [], next: null },
        });
      }
      return route.fulfill({
        json: { approvals: [pendingItem, approvedItem, executedItem], workflowApprovals: [], next: null },
      });
    });

    // 1. Waiting approval displays all 9 metadata dimensions + explicit irreversible warning.
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Approvals' }).click();
    await expect(page).toHaveURL(/\/approvals$/);
    const deleteCard = page.getByRole('article', { name: 'gcal_delete_event' });
    await expect(deleteCard.getByText('Irreversible destructive action', { exact: true })).toBeVisible();
    await expect(deleteCard.getByText('Cursor Laptop')).toBeVisible();
    await expect(deleteCard.getByText('Alice Primary')).toBeVisible();
    await expect(deleteCard.getByText('https://www.googleapis.com/auth/calendar.events')).toBeVisible();
    await expect(deleteCard.getByRole('button', { name: 'Copy link' })).toBeVisible();
    await assertAccessible(page, 'Phase 4 Waiting destructive approval (light)');

    // 2. Approved (awaiting retry) clearly distinguishes approved from executed + offers Revoke unused approval.
    await page.getByRole('button', { name: 'Approved (awaiting retry)', exact: true }).click();
    const issueCard = page.getByRole('article', { name: 'github_create_issue' });
    await expect(issueCard.getByText('Approved once — NOT executed yet')).toBeVisible();
    await expect(issueCard.getByRole('button', { name: 'Copy approval ID' })).toBeVisible();
    await expect(issueCard.getByRole('button', { name: 'Revoke unused approval' })).toBeVisible();
    await expect(issueCard.locator('.ws-approval-meta').getByText('acme/demo', { exact: true })).toBeVisible();

    // 3. Executed tab displays execution receipt, latency, and safe HTTPS resource link.
    await page.getByRole('button', { name: 'Executed', exact: true }).click();
    const receipt = page.getByRole('region', { name: 'Execution receipt' });
    await expect(receipt).toBeVisible();
    await expect(receipt.getByText('142 ms')).toBeVisible();
    const resourceLink = receipt.getByRole('link', { name: 'Open resource' });
    await expect(resourceLink).toHaveAttribute('href', 'https://github.com/acme/demo/issues/42');

    // 4. Direct deep link (?request=...) loads approved state and updates live to Executed via /api/approvals/live!
    await page.goto(`/approvals?request=${approvedAwaitingId}`);
    await expect(page.getByText('Approved once — NOT executed yet')).toBeVisible();
    clientExecutedApprovedItem = true;
    await expect(page.getByRole('region', { name: 'Execution receipt' })).toBeVisible({ timeout: 4_000 });
    await expect(page.getByText('Executed · Succeeded').first()).toBeVisible();

    // 5. History view + dark mode Axe check + responsive check.
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Client approval history' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Workflow decisions' })).toBeVisible();
    await assertAccessible(page, 'Phase 4 History view (light)');

    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await assertAccessible(page, 'Phase 4 Approvals (dark)');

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
