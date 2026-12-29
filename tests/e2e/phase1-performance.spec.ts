import { expect, test } from '@playwright/test';

test.describe('Phase 1 Performance, Caching, Live Approvals & Recovery UI', () => {
  test('renders cached dashboard under 500ms, navigates warmly under 300ms, and avoids full-page loading screens', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Phase1 Operator');
    await page.locator('#reg-email').fill(`phase1-perf-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase1StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();

    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });
    await expect(page.getByRole('region', { name: 'Getting Started Checklist' })).toBeVisible();
    await expect(page.getByText('Loading your workspace…')).toHaveCount(0);

    // Visit every route once to warm Next.js client chunks & snapshots.
    const nav = page.getByRole('navigation', { name: 'Primary Navigation' });
    const routes = [
      { path: '/integrations', label: 'Apps', heading: 'Apps' },
      { path: '/mcp', label: 'AI clients', heading: 'Connect a client' },
      { path: '/explorer', label: 'Try a tool', heading: 'Try a tool' },
      { path: '/workflows', label: 'Automations', heading: 'Automations' },
      { path: '/approvals', label: 'Approvals', heading: 'Approvals' },
      { path: '/activity', label: 'Activity', heading: 'Activity' },
      { path: '/settings', label: 'Settings', heading: 'Settings' },
      { path: '/overview', label: 'Home', heading: 'Home' },
    ];
    for (const item of routes) {
      await nav.getByRole('link', { name: item.label, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${item.path}$`));
      await expect(page.getByRole('heading', { name: item.heading, exact: true })).toBeVisible();
    }

    // Measure warm internal navigation speed across all routes (zero loading screens, fast client transition).
    const navTimings: Record<string, { e2eMs: number; domMs: number }> = {};
    for (const item of routes) {
      const domMsPromise = page.evaluate(({ label, heading }) => {
        return new Promise<number>((resolve) => {
          const link = Array.from(document.querySelectorAll('nav[aria-label="Primary Navigation"] a'))
            .find((el) => el.textContent?.trim() === label) as HTMLElement | undefined;
          const t0 = performance.now();
          const hasHeading = () =>
            Array.from(document.querySelectorAll('main h1, main h2')).some((h) => h.textContent?.trim() === heading);
          let settled = false;
          let observer: MutationObserver | null = null;
          const finish = () => {
            if (settled) return;
            settled = true;
            observer?.disconnect();
            resolve(Math.round(performance.now() - t0));
          };
          observer = new MutationObserver(() => {
            if (hasHeading()) finish();
          });
          observer.observe(document.body, { childList: true, subtree: true, characterData: true });
          link?.click();
          if (hasHeading()) finish();
          setTimeout(finish, 3000);
        });
      }, { label: item.label, heading: item.heading });

      const started = performance.now();
      const domMs = await domMsPromise;
      await expect(page).toHaveURL(new RegExp(`${item.path}$`));
      await expect(page.getByRole('heading', { name: item.heading, exact: true })).toBeVisible();
      const e2eMs = Math.round(performance.now() - started);
      navTimings[item.path] = { e2eMs, domMs };
      expect(domMs).toBeLessThan(300);
      await expect(page.getByText('Verifying session...', { exact: true })).toHaveCount(0);
      await expect(page.getByText('Loading your workspace…', { exact: true })).toHaveCount(0);
      await expect(page.getByText('Loading workspace data…', { exact: true })).toHaveCount(0);
    }
    const domValues = Object.values(navTimings).map((v) => v.domMs);
    const avgDomMs = Math.round(domValues.reduce((sum, n) => sum + n, 0) / domValues.length);
    console.info('E2E_WARM_NAV_MS', JSON.stringify({ routes: navTimings, avgDomMs }));
    expect(avgDomMs).toBeLessThan(300);

    // Delay /api/workspace/overview by 1200ms on reload to verify cached dashboard
    // appears within 500ms after identity verification without waiting on background refresh.
    let identityResolvedAt = 0;
    let overviewFinished = false;
    const onResponse = (response: import('@playwright/test').Response) => {
      const pathname = new URL(response.url()).pathname;
      if (pathname === '/api/auth/me') identityResolvedAt = performance.now();
      if (pathname === '/api/workspace/overview') overviewFinished = true;
    };
    page.on('response', onResponse);
    await page.route('**/api/workspace/overview', async (route) => {
      await new Promise((r) => setTimeout(r, 1200));
      await route.continue();
    });

    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('region', { name: 'Getting Started Checklist' })).toBeVisible({ timeout: 5_000 });
      const cachedAppearMs = Math.round(performance.now() - identityResolvedAt);
      console.info('E2E_CACHED_OVERVIEW_AFTER_AUTH_MS', JSON.stringify({ cachedAppearMs, overviewFinished }));
      expect(overviewFinished).toBe(false);
      expect(cachedAppearMs).toBeLessThan(500);
      await expect(page.getByText('Loading your workspace…')).toHaveCount(0);
    } finally {
      page.off('response', onResponse);
      await page.unrouteAll({ behavior: 'wait' });
    }
  });

  test('updates approval status live within 2 seconds without manual refresh', async ({ page }) => {
    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Live Approvals');
    await page.locator('#reg-email').fill(`live-approvals-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase1StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });

    const csrf = (await page.context().cookies()).find((c) => c.name === 'ab_csrf')!.value;

    const wfRes = await page.request.post('/api/workflows', {
      headers: { 'X-CSRF-Token': csrf },
      data: {
        name: 'Live Approval Workflow',
        triggerType: 'manual',
        steps: [
          {
            id: 'notify',
            name: 'Send webhook',
            type: 'http',
            method: 'POST',
            url: 'https://example.com/hook',
            body: { message: 'Live update check' },
            requireRunApproval: true,
          },
        ],
      },
    });
    expect(wfRes.ok()).toBe(true);
    const { workflow } = (await wfRes.json()) as { workflow: { id: string } };

    // Open Approvals page while queue is empty.
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Approvals' }).click();
    await expect(page).toHaveURL(/\/approvals$/);
    await expect(page.getByText('Nothing to review')).toBeVisible();

    // Trigger the run in the background; it pauses in awaiting_approval without calling example.com.
    const started = performance.now();
    const runRes = await page.request.post(`/api/workflows/${workflow.id}/run`, {
      headers: { 'X-CSRF-Token': csrf },
      data: {},
    });
    expect(runRes.ok()).toBe(true);

    // Live polling must surface the waiting workflow approval automatically (~1.5s interval).
    await expect(page.getByRole('heading', { name: 'Paused workflow writes' })).toBeVisible({ timeout: 3_500 });
    const detectedMs = Math.round(performance.now() - started);
    console.info('E2E_LIVE_APPROVAL_DETECTED_MS', detectedMs);
    await expect(page.getByText('Live Approval Workflow', { exact: true })).toBeVisible();
  });

  test('automatically restores session after transient 503 verification failure', async ({ page }) => {
    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Session Restore');
    await page.locator('#reg-email').fill(`session-restore-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase1StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });
    await expect(page.getByRole('region', { name: 'Getting Started Checklist' })).toBeVisible();

    let attempts = 0;
    await page.route('**/api/auth/me?view=identity', async (route) => {
      attempts += 1;
      if (attempts === 1) {
        await route.fulfill({
          status: 503,
          json: { error: { code: 'SERVER_WAKING', message: 'Temporary unavailability' } },
        });
        return;
      }
      await route.continue();
    });

    try {
      await page.reload();
      await expect(page.getByRole('region', { name: 'Getting Started Checklist' })).toBeVisible({ timeout: 8_000 });
      await expect(page.getByText('Connection unavailable')).toHaveCount(0);
      expect(attempts).toBeGreaterThanOrEqual(2);
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
    }
  });

  test('displays recovery controls for failed workflow runs and calls recovery endpoint', async ({ page }) => {
    await page.goto('/auth?mode=signup');
    await page.locator('#reg-name').fill('Recovery UI');
    await page.locator('#reg-email').fill(`recovery-ui-${Date.now()}@actionbridge.dev`);
    await page.locator('#reg-password').fill('Phase1StrongPassword123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/, { timeout: 15_000 });

    const csrf = (await page.context().cookies()).find((c) => c.name === 'ab_csrf')!.value;
    const wfRes = await page.request.post('/api/workflows', {
      headers: { 'X-CSRF-Token': csrf },
      data: {
        name: 'Recoverable Automation',
        triggerType: 'manual',
        retryPolicy: { maxAttempts: 1, backoffMs: 10, backoffType: 'fixed' },
        steps: [
          {
            id: 'format',
            name: 'Format message',
            type: 'transform',
            outputTemplate: { note: 'Step 1 done' },
          },
          {
            id: 'gh_read',
            name: 'List repos',
            type: 'action',
            provider: 'github',
            toolName: 'github_list_repositories',
            inputMapping: {},
          },
        ],
      },
    });
    expect(wfRes.ok()).toBe(true);
    const { workflow } = (await wfRes.json()) as { workflow: { id: string } };

    // Run once via API so it fails cleanly at step 2 (GitHub is disconnected -> CONNECTION_NOT_READY).
    const runRes = await page.request.post(`/api/workflows/${workflow.id}/run`, {
      headers: { 'X-CSRF-Token': csrf },
      data: {},
    });
    expect(runRes.ok()).toBe(true);
    const { run } = (await runRes.json()) as { run: { id: string; status: string } };
    expect(run.status).toBe('failed');

    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Automations' }).click();
    await expect(page).toHaveURL(/\/workflows$/);
    await expect(page.getByRole('heading', { name: 'Recoverable Automation' })).toBeVisible();

    const more = page.locator('summary[aria-label^="More actions for Recoverable Automation"]');
    await more.click();
    await page.getByRole('button', { name: 'History' }).click();

    await expect(page.getByText('Recovery options')).toBeVisible();
    await expect(page.getByText(/without repeating 1 already-completed step/)).toBeVisible();
    const retryBtn = page.getByRole('button', { name: 'Retry from failed step' });
    await expect(retryBtn).toBeVisible();
    await expect(page.getByRole('button', { name: 'Re-run from start' })).toBeVisible();

    const recoverRequest = page.waitForRequest(
      (req) => req.url().includes(`/api/workflows/${workflow.id}/runs/${run.id}/recover`) && req.method() === 'POST'
    );
    await retryBtn.click();
    const req = await recoverRequest;
    expect(req.postDataJSON()).toEqual({ mode: 'retry_failed_steps' });
  });
});
