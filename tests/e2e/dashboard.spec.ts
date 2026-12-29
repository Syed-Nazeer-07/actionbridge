import { expect, test } from '@playwright/test';

test.describe('ActionBridge Dashboard E2E', () => {
  test('registers a user, navigates all core screens, mints MCP token, toggles tools, runs diagnostics, creates workflow, checks activity & theme', async ({
    page,
  }) => {
    const uniqueEmail = `e2e-${Date.now()}@actionbridge.dev`;

    // 1. Landing -> Register
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Your AI does the work\. You approve what matters\./ })).toBeVisible();
    await page.getByRole('link', { name: 'Create free account' }).first().click();
    await expect(page).toHaveURL(/\/auth\?mode=signup/);

    await page.locator('#reg-name').fill('E2E Operator');
    await page.locator('#reg-email').fill(uniqueEmail);
    await page.locator('#reg-password').fill('E2EStrongPassword123!');
    await page.getByRole('button', { name: 'Create account' }).click();

    // 2. Overview screen
    await expect(page).toHaveURL(/\/overview/);
    await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
    const gettingStarted = page.getByRole('region', { name: 'Getting Started Checklist' });
    await expect(gettingStarted).toBeVisible();
    await expect(gettingStarted.getByText('0 of 29 apps connected')).toBeVisible();

    // Phase 1: operational metrics are actual API values and can be refreshed.
    await page.getByText('Usage and automation details').click();
    await expect(page.getByText('Queued runs')).toBeVisible();
    await expect(page.getByText('Platform operational').first()).toBeVisible();
    await page.getByRole('button', { name: 'Refresh overview' }).click();
    await expect(page.getByText(/Last updated at/)).toBeVisible();

    // Command palette should open through the keyboard and close on Escape.
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Search commands' }).fill('Apps');
    await expect(page.getByRole('button', { name: /Go to Apps/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();

    // 3. Integrations screen (honest disconnected state + OAuth missing env indicator)
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Apps' }).click();
    await expect(page).toHaveURL(/\/integrations/);
    await expect(page.getByRole('heading', { name: 'Apps', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'YouTube' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Google Calendar' })).toBeVisible();
    const github = page.getByRole('article', { name: 'GitHub', exact: true });
    await expect(github).toBeVisible();
    const openGitHub = github.getByRole('button', { name: 'Connect GitHub' });
    await openGitHub.click();
    const credentialDialog = page.getByRole('dialog', { name: 'Connect GitHub' });
    await expect(credentialDialog).toBeVisible();
    const oauthUnavailable = credentialDialog.getByRole('button', { name: 'OAuth unavailable' });
    if (await oauthUnavailable.count()) await expect(oauthUnavailable).toBeDisabled();
    await credentialDialog.getByRole('button', { name: 'Inspect capabilities & scopes' }).click();
    await expect(credentialDialog.getByRole('button', { name: 'Hide capabilities' })).toHaveAttribute('aria-expanded', 'true');
    await credentialDialog.getByRole('button', { name: 'Hide capabilities' }).click();
    await expect(credentialDialog.getByRole('button', { name: 'Verify & Connect' })).toBeDisabled();
    await credentialDialog.getByLabel('Official Token / API Key').fill('not-a-real-token');
    await page.keyboard.press('Escape');
    await expect(credentialDialog).toBeHidden();
    await openGitHub.click();
    await expect(credentialDialog.getByLabel('Official Token / API Key')).toHaveValue('');
    await credentialDialog.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('searchbox', { name: 'Search apps' }).fill('no-provider-matches');
    await expect(page.getByText('No apps match these filters.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(github).toBeVisible();

    // 4. MCP Server screen (mint token, copy modal, toggle tool, run diagnostics)
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'AI clients' }).click();
    await expect(page).toHaveURL(/\/mcp/);
    await page.getByLabel('Name', { exact: true }).fill('Playwright MCP Client');
    await expect(page.getByLabel('Token permissions')).toHaveValue('mcp:read');
    await page.getByLabel('Token lifetime').selectOption('7');
    await page.getByRole('button', { name: 'Create token' }).click();
    await expect(page.getByText('New MCP access token (shown once)')).toBeVisible();
    await expect(page.getByText(/ab_mcp_/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss secret' }).click();
    await expect(page.getByText('New MCP access token (shown once)')).toBeHidden();

    // Edit the newly minted credential independently of endpoint permissions.
    await page.getByRole('button', { name: 'Edit agent policy Playwright MCP Client' }).click();
    const agentProfile = page.getByRole('form', { name: 'Edit agent permission profile' });
    await agentProfile.getByLabel('Agent tool access').selectOption('selected');
    await agentProfile.getByLabel('Agent calls per minute').fill('12');
    await agentProfile.getByRole('button', { name: 'Save agent policy' }).click();
    await expect(page.getByRole('row', { name: /Playwright MCP Client/ }).getByText(/0 selected tools · 12\/min/)).toBeVisible();

    // Set github_create_issue to ask first
    await page.getByRole('region', { name: 'Rules' }).locator('summary').filter({ hasText: 'GitHub' }).click();
    const createIssueRule = page.getByRole('group', { name: 'Rule for github_create_issue' });
    await createIssueRule.getByRole('button', { name: 'Ask' }).click();
    await expect(createIssueRule.getByRole('button', { name: 'Ask' })).toHaveAttribute('aria-pressed', 'true');

    // Run real endpoint diagnostics
    await page.getByRole('button', { name: 'Run a connection check' }).click();
    await expect(page.getByRole('heading', { name: 'Connection check' })).toBeVisible();
    await page.getByRole('button', { name: 'VS Code' }).click();
    await expect(page.getByText(/"servers":/)).toBeVisible();
    await page.getByRole('button', { name: 'Revoke token Playwright MCP Client' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke', exact: true }).click();
    await expect(page.getByRole('row', { name: /Playwright MCP Client/ }).getByText('Revoked')).toBeVisible();

    // 5. Tool Explorer screen (select tool, execute and observe real CONNECTION_NOT_READY error)
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Try a tool' }).click();
    await expect(page).toHaveURL(/\/explorer/);
    await expect(page.getByRole('heading', { name: 'Try a tool' })).toBeVisible();
    const toolCatalog = page.getByRole('region', { name: 'Tool catalog' });
    await toolCatalog.getByRole('textbox', { name: 'Search tools' }).fill('List GitHub Repositories');
    await expect(toolCatalog.getByRole('button', { name: /github_list_repositories/ })).toBeVisible();
    await toolCatalog.getByRole('combobox', { name: 'Access filter' }).selectOption('authorized');
    await expect(toolCatalog.getByText('No matching tools.')).toBeVisible();
    await toolCatalog.getByRole('button', { name: 'Clear filters' }).click();
    await toolCatalog.getByRole('combobox', { name: 'Operation filter' }).selectOption('read');
    await toolCatalog.getByRole('button', { name: /github_list_repositories/ }).click();
    await page.getByRole('button', { name: 'Raw JSON' }).click();
    await page.getByRole('textbox', { name: 'Tool arguments JSON' }).fill('[]');
    await page.getByRole('button', { name: 'Execute Tool' }).click();
    await expect(page.getByText('VALIDATION_ERROR', { exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: 'Tool arguments JSON' }).fill('{}');
    await page.getByRole('button', { name: 'Form Mode' }).click();
    await page.getByRole('button', { name: 'Execute Tool' }).click();
    await expect(page.getByText('CONNECTION_NOT_READY')).toBeVisible();

    // 6. Approvals screen
    await page.getByRole('link', { name: 'Approvals' }).click();
    await expect(page).toHaveURL(/\/approvals/);
    await expect(page.getByRole('heading', { name: 'Approvals', exact: true })).toBeVisible();

    // 7. Workflows screen (create deterministic transform workflow and run it!)
    await page.getByRole('navigation', { name: 'Primary Navigation' }).getByRole('link', { name: 'Automations' }).click();
    await expect(page).toHaveURL(/\/workflows/);
    await page.getByRole('button', { name: 'New automation' }).click();
    await page.getByLabel('Automation name').fill('Unsaved draft');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.getByLabel('Automation name')).toHaveValue('Unsaved draft');
    await page.locator('form input[type="text"]').first().fill('E2E Deterministic Transform');
    await page.getByRole('button', { name: 'Add transform' }).click();
    await page.getByRole('textbox', { name: 'Step 2 name' }).fill('Second transform');
    await page.getByRole('textbox', { name: 'Mapping message', exact: true }).nth(1).fill('Visual mapping verified');
    await page.getByRole('button', { name: 'Move step 2 up' }).click();
    await expect(page.getByRole('textbox', { name: 'Step 1 name' })).toHaveValue('Second transform');
    await page.getByRole('button', { name: 'Canvas', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Workflow canvas' })).toBeVisible();
    await page.getByRole('button', { name: 'Select node 2' }).click();
    await expect(page.getByRole('textbox', { name: 'Step 2 name' })).toHaveValue('Format Payload');
    const canvas = page.getByRole('region', { name: 'Workflow canvas' });
    await expect(canvas.getByRole('button', { name: 'Select node 2' })).toHaveAttribute('aria-pressed', 'true');
    await canvas.getByRole('button', { name: 'Compact', exact: true }).click();
    await expect(canvas.getByRole('button', { name: 'Compact', exact: true })).toHaveAttribute('aria-pressed','true');
    await canvas.getByRole('button', { name: 'Previous node' }).click();
    await expect(page.getByRole('textbox', { name: 'Step 1 name' })).toHaveValue('Second transform');
    await canvas.getByRole('combobox', { name: 'Jump to node' }).selectOption('1');
    await expect(page.getByRole('textbox', { name: 'Step 2 name' })).toHaveValue('Format Payload');
    await canvas.getByRole('button', { name: 'condition', exact: true }).click();
    await expect(canvas.getByText('Stop workflow', { exact: false })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Step 3 name' })).toHaveValue('Check condition');
    await canvas.getByRole('button', { name: 'Remove node 3' }).click();
    await expect(page.getByRole('textbox', { name: 'Step 2 name' })).toHaveValue('Format Payload');
    await page.getByRole('button', { name: 'Advanced JSON' }).click();
    await expect(page.getByLabel('Steps definition')).toHaveValue(/Second transform/);
    await page.getByRole('button', { name: 'Visual', exact: true }).click();
    await page.getByRole('button', { name: 'Test steps' }).click();
    await expect(page.getByText('Test results. Nothing was sent.')).toBeVisible();
    await page.getByRole('button', { name: 'Save automation' }).click();
    await expect(page.getByText('E2E Deterministic Transform')).toBeVisible();
    await page.getByRole('button', { name: 'Edit E2E Deterministic Transform' }).click();
    await expect(page.getByRole('textbox', { name: 'Mapping message', exact: true }).first()).toHaveValue('Visual mapping verified');
    await page.getByLabel('Automation name').fill('E2E Updated Workflow');
    await page.locator('summary').filter({ hasText: /^Advanced$/ }).click();
    await page.getByLabel('Maximum attempts').fill('2');
    await page.getByRole('button', { name: 'Save automation' }).click();
    await expect(page.getByText('E2E Updated Workflow')).toBeVisible();
    await expect(page.getByText('Retries: 2x exponential')).toBeVisible();
    const library = page.getByRole('region', { name: 'Your automations' });
    await library.getByRole('searchbox', { name: 'Search automations' }).fill('not-a-matching-workflow');
    await expect(page.getByText('No matching automations')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByRole('heading', { name: 'E2E Updated Workflow' })).toBeVisible();
    await library.getByRole('button', { name: /^Paused/ }).click();
    await expect(page.getByText('No matching automations')).toBeVisible();
    await library.getByRole('button', { name: /^All/ }).click();
    await expect(page.getByRole('heading', { name: 'E2E Updated Workflow' })).toBeVisible();

    const moreActions = page.locator('summary[aria-label^="More actions for"]').first();
    const customRun = page.getByRole('button', { name: 'Run with custom data' }).first();
    await moreActions.click();
    await expect(customRun).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(customRun).toBeHidden();
    await moreActions.click();
    await customRun.click();
    await expect(customRun).toBeHidden();
    const runPayloadPanel = page.getByRole('region', { name: 'Manual run payload' });
    await expect(runPayloadPanel).toBeVisible();
    await runPayloadPanel.getByRole('textbox', { name: 'Trigger payload', exact: true }).fill('{"note":"Canvas E2E"}');
    let historyRequests = 0;
    await page.route('**/api/workflows/*/runs', async (route) => {
      const response = await route.fetch();
      const history = await response.json();
      if (++historyRequests === 1 && history.runs[0]) history.runs[0].status = 'queued';
      await route.fulfill({ response, json: history });
    });
    await page.getByRole('button', { name: 'Run with this data' }).click();
    await expect(page.getByText(/Workflow run .* · succeeded/)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Execution history', exact: true })).toBeVisible();
    await expect(page.getByText(/Active runs refresh/)).toBeVisible();
    await expect(page.getByText(/Active runs refresh/)).toBeHidden({ timeout: 10_000 });
    expect(historyRequests).toBeGreaterThanOrEqual(2);

    // 8. Activity screen (verify logged CONNECTION_NOT_READY from Tool Explorer)
    await page.getByRole('link', { name: 'Activity' }).click();
    await expect(page).toHaveURL(/\/activity/);
    const activitySearch = page.getByRole('searchbox', { name: 'Search execution logs' });
    await activitySearch.fill('github_list_repositories');
    await page.getByRole('combobox', { name: 'Filter by provider' }).selectOption('github');
    const event = page.getByRole('button', { name: /github_list_repositories/ }).first();
    await expect(event).toBeVisible();
    await event.click();
    await expect(event).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('button', { name: 'Copy execution metadata' })).toBeVisible();
    await expect(page.getByText('Avg. latency', { exact: true })).toBeVisible();

    // 9. Settings screen (active sessions + theme toggle + sign out)
    await page.getByRole('link', { name: 'Settings' }).click();
    await expect(page).toHaveURL(/\/settings/);
    await expect(page.getByText('Active Sessions')).toBeVisible();
    await expect(page.getByText('Current')).toBeVisible();

    await page.getByRole('button', { name: /Switch to .* Theme/ }).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/auth\?mode=signin/);
  });
});


test('mobile dashboard navigation traps focus and closes via Escape or link selection', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/register');
  await page.locator('#reg-name').fill('Mobile Operator');
  await page.locator('#reg-email').fill(`mobile-e2e-${Date.now()}@actionbridge.dev`);
  await page.locator('#reg-password').fill('E2EStrongPassword123!');
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page).toHaveURL(/\/overview/);
  const openNavigation = page.getByRole('button', { name: 'Open navigation' });
  await openNavigation.click();

  const dialog = page.getByRole('dialog', { name: 'Navigation menu' });
  await expect(dialog).toBeVisible();
  await expect(openNavigation).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(openNavigation).toHaveAttribute('aria-expanded', 'false');

  await openNavigation.click();
  await dialog.getByRole('link', { name: 'Automations' }).click();
  await expect(page).toHaveURL(/\/workflows/);
  await expect(dialog).toBeHidden();

  await openNavigation.click();
  await dialog.getByRole('link', { name: 'AI clients' }).click();
  await expect(page.getByRole('heading', { name: 'Connect a client' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('dashboard navigation keeps its shell and shows visited pages during refresh', async ({ page }) => {
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Navigation Operator');
  await page.locator('#reg-email').fill(`navigation-${Date.now()}@actionbridge.dev`);
  await page.locator('#reg-password').fill('E2EStrongPassword123!');
  await page.getByRole('button', { name: 'Create account' }).click();

  const nav = page.getByRole('navigation', { name: 'Primary Navigation' });
  const header = page.locator('header.ab-workspace-header');
  await expect(header.getByRole('status')).toHaveText('Platform operational');
  await nav.evaluate((element) => element.setAttribute('data-navigation-probe', 'retained'));

  let documents = 0;
  let sessionChecks = 0;
  page.on('request', (request) => {
    if (request.resourceType() === 'document') documents++;
    if (new URL(request.url()).pathname === '/api/auth/me') sessionChecks++;
  });

  await nav.getByRole('link', { name: 'Apps' }).click();
  await expect(page.getByRole('heading', { name: 'GitHub', exact: true })).toBeVisible();
  await nav.getByRole('link', { name: 'AI clients' }).click();
  await expect(page.getByRole('heading', { name: 'Connect a client' })).toBeVisible();
  await page.getByRole('button', { name: 'VS Code' }).click();
  await expect(page.getByText(/"servers":/)).toBeVisible();

  let resumeRefresh!: () => void;
  const waitForRefresh = new Promise<void>((resolve) => { resumeRefresh = resolve; });
  await page.route('**/api/integrations', async (route) => {
    await waitForRefresh;
    await route.continue();
  });
  try {
    const refreshStarted = page.waitForRequest('**/api/integrations');
    await nav.getByRole('link', { name: 'Apps' }).click();
    await refreshStarted;
    await expect(page.getByRole('heading', { name: 'GitHub', exact: true })).toBeVisible();
    await expect(nav).toHaveAttribute('data-navigation-probe', 'retained');
    await expect(page.locator('.ws-route-content')).toHaveCSS('animation-name', 'none');
    expect(documents).toBe(0);
    expect(sessionChecks).toBe(0);
  } finally {
    resumeRefresh();
    await page.unrouteAll({ behavior: 'wait' });
  }

  const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'ab_csrf');
  const logout = await page.request.post('/api/auth/logout', {
    headers: { 'X-CSRF-Token': csrf!.value },
  });
  expect(logout.ok()).toBe(true);
  await nav.getByRole('link', { name: 'AI clients' }).click();
  await expect(page).toHaveURL(/\/auth\?mode=signin&next=%2Fmcp/);
});

test('an expired approval decision reloads the queue and leaves no actionable request', async ({ page }) => {
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Approval Operator');
  await page.locator('#reg-email').fill(`approvals-${Date.now()}@actionbridge.dev`);
  await page.locator('#reg-password').fill('E2EStrongPassword123!');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/overview/);

  const id = '8ef0797a-b81c-4ee2-b883-390182a09351';
  let decisions = 0;
  await page.route('**/api/approvals?status=pending', (route) => route.fulfill({ json: {
    approvals: decisions ? [] : [{
      id, provider: 'github', toolName: 'github_create_issue', riskLevel: 'write',
      summary: 'Create issue in demo/example', argumentsPreview: { repo: 'example' },
      status: 'pending', requestedBySource: 'explorer',
      createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
    }],
  } }));
  await page.route(`**/api/approvals/${id}/approve`, (route) => {
    decisions++;
    return route.fulfill({ status: 409, json: {
      error: { code: 'APPROVAL_EXPIRED', message: 'This approval has expired.' },
    } });
  });

  await page.getByRole('link', { name: 'Approvals' }).click();
  const approve = page.getByRole('button', { name: 'Approve Once' });
  await expect(approve).toBeDisabled();
  await page.getByRole('checkbox', { name: /I reviewed the request/ }).check();
  await approve.click();
  await expect(page.getByRole('alert').filter({ hasText: 'This approval has expired.' })).toBeVisible();
  await expect(approve).toHaveCount(0);
  expect(decisions).toBe(1);
});


test('workflow approval inbox requires explicit review and resumes one run',async({page})=>{
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Workflow Reviewer');
  await page.locator('#reg-email').fill(`workflow-approval-${Date.now()}@actionbridge.dev`);
  await page.locator('#reg-password').fill('E2EStrongPassword123!');
  await page.getByRole('button',{name:'Create account'}).click();
  await expect(page).toHaveURL(/\/overview/);
  const workflowId='09632d69-bc97-48a7-a4f1-009c8f5587d2',runId='560c800d-7d46-4faf-a69a-488774ddbf4e',id='7ad91073-9edf-4f66-a21c-63ab57c75956';
  let decisions=0;
  await page.route('**/api/approvals?status=pending',route=>route.fulfill({json:{
    approvals:[],workflowApprovals:decisions?[]:[{id,workflowId,runId,workflowName:'Daily notification',stepId:'send',summary:'Send a Slack message',argumentsPreview:{channelId:'C123',text:'Review me'},expiresAt:new Date(Date.now()+60000).toISOString()}],
  }}));
  await page.route(`**/api/workflows/${workflowId}/runs/${runId}/approval`,route=>{
    expect(route.request().postDataJSON()).toEqual({stepId:'send',decision:'approve'});
    decisions++;
    return route.fulfill({json:{run:{status:'queued'}}});
  });
  await page.getByRole('link',{name:'Approvals'}).click();
  await expect(page.getByRole('heading',{name:'Paused workflow writes'})).toBeVisible();
  await expect(page.getByText('Daily notification',{exact:true})).toBeVisible();
  const approve=page.getByRole('button',{name:'Approve and resume'});
  await expect(approve).toBeDisabled();
  await page.getByRole('checkbox',{name:/I reviewed the action/}).check();
  await approve.click();
  await expect(approve).toHaveCount(0);
  expect(decisions).toBe(1);
});

test('public pages fit mobile viewports and theme navigation remains usable', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Your AI does the work\. You approve what matters\./ })).toBeVisible();
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(await fits()).toBe(true);
  await page.getByRole('button', { name: 'Toggle theme' }).click();
  await expect(page.getByRole('figure', { name: 'Approval request example' })).toBeVisible();
  expect(await fits()).toBe(true);
  await page.locator('main').getByRole('link', { name: 'Create free account', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Create your ActionBridge account' })).toBeVisible();
  expect(await fits()).toBe(true);
  await page.getByRole('button', { name: 'Switch to sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to ActionBridge' })).toBeVisible();
  expect(await fits()).toBe(true);
});



test('landing covers the product with working anchors, setup and theme', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Your AI does the work\. You approve what matters\./ })).toBeVisible();
  await expect(page.getByRole('figure', { name: 'Approval request example' })).toHaveAttribute('data-decision','waiting');
  await expect(page.getByRole('link', { name: 'Demo', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'See how a request flows' })).toHaveAttribute('href','#platform');
  await page.getByRole('link', { name: 'See how a request flows' }).click();
  await expect(page).toHaveURL(/#platform/);
  const nav = page.getByRole('navigation', { name: 'Product navigation' });
  await nav.getByRole('link', { name: 'Setup' }).click();
  await expect(page).toHaveURL(/#connect/);
  const clients = page.getByRole('group', { name: 'AI client' });
  await expect(clients.getByRole('button', { name: 'Claude Code' })).toHaveAttribute('aria-pressed','true');
  await expect(page.getByLabel('Claude Code configuration')).toContainText('claude mcp add --transport http');
  await clients.getByRole('button', { name: 'VS Code' }).click();
  await expect(clients.getByRole('button', { name: 'VS Code' })).toHaveAttribute('aria-pressed','true');
  await expect(page.getByLabel('VS Code configuration')).toContainText('"type": "http"');
  await expect(page.getByLabel('VS Code configuration')).toContainText('YOUR_ACTIONBRIDGE_TOKEN');
  await nav.getByRole('link', { name: 'Security' }).click();
  await expect(page).toHaveURL(/#security/);
  for (const name of ['Encrypted credentials','Server-side rules','Separate client tokens','Full history']) {
    await expect(page.locator('#security').getByRole('heading', { name })).toBeVisible();
  }
  for (const id of ['platform','features','connect','integrations','use-cases','security','questions']) {
    await expect(page.locator('#' + id)).toBeVisible();
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1)).toBe(true);
  // The first visit follows the system; an explicit choice is remembered.
  await expect(page.locator('html')).toHaveCSS('--ab-accent','#067a48');
  await page.getByRole('button', { name:'Toggle theme' }).click();
  await expect(page.locator('html')).toHaveCSS('--ab-accent','#19e68c');
  await page.reload();
  await expect(page.locator('html')).toHaveCSS('--ab-accent','#19e68c');
  await page.goto('/demo');
  await expect(page).toHaveURL(/\/#platform$/);
});

test('approval demo takes decisions, and all motion can be paused', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width:1280,height:900 });
  await page.emulateMedia({ reducedMotion:'no-preference' });
  await page.goto('/');
  const demo = page.getByRole('figure', { name:'Approval request example' });
  const approve = demo.getByRole('button', { name:'Approve once' });
  await expect(demo).toHaveAttribute('data-decision','reading');
  await expect(approve).toHaveAttribute('aria-disabled','true');
  await expect(demo).toHaveAttribute('data-decision','waiting',{ timeout:20_000 });
  await approve.click();
  await expect(demo).toHaveAttribute('data-decision','approved');
  await expect(demo.getByRole('status')).toContainText('Approved once');
  await expect(demo.getByRole('list', { name:'Recent calls' })).toContainText('approved');
  await expect(demo).toHaveAttribute('data-decision','waiting',{ timeout:30_000 });
  await demo.getByRole('button', { name:'Deny' }).click();
  await expect(demo).toHaveAttribute('data-decision','denied');
  await expect(demo.getByRole('status')).toContainText('never receives the request');
  const running = () => page.evaluate(()=>document.getAnimations().filter(a=>a.playState==='running').length);
  expect(await running()).toBeGreaterThan(0);
  await page.getByRole('button', { name:'Pause motion' }).click();
  await expect.poll(running).toBe(0);
  await expect(page.getByRole('button', { name:'Play motion' })).toBeVisible();
  // The scripted loop freezes too, not only the CSS.
  await page.waitForTimeout(4_000);
  await expect(demo).toHaveAttribute('data-decision','denied');
  await page.setViewportSize({width:360,height:800});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1)).toBe(true);
});

test('the untouched demo plays by itself, and stays still for reduced motion', async ({ page }) => {
  await page.setViewportSize({ width:1280,height:900 });
  await page.emulateMedia({ reducedMotion:'no-preference' });
  await page.goto('/');
  const demo = page.getByRole('figure', { name:'Approval request example' });
  await expect(demo).toHaveAttribute('data-decision','approved',{ timeout:20_000 });
  await page.emulateMedia({ reducedMotion:'reduce' });
  await page.reload();
  expect(await page.evaluate(()=>document.getAnimations().filter(a=>a.effect?.getTiming().iterations===Infinity).length)).toBe(0);
  await page.waitForTimeout(7_000);
  await expect(demo).toHaveAttribute('data-decision','waiting');
  // Without motion the visitor can still decide and move on.
  await demo.getByRole('button', { name:'Approve once' }).click();
  await expect(demo).toHaveAttribute('data-decision','approved');
  await demo.getByRole('button', { name:'Try another request' }).click();
  await expect(demo).toHaveAttribute('data-decision','waiting');
  await expect(demo).toContainText('slack_send_message');
});

test('landing keeps its content at every width and captures public design screenshots', async ({page},testInfo)=>{
  await page.setViewportSize({width:1440,height:900});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/');
  const content = async () => {
    await expect(page.getByRole('figure',{name:'Approval request example'})).toBeVisible();
    await expect(page.getByRole('group',{name:'AI client'})).toBeVisible();
    await expect(page.getByRole('list',{name:'Integrations'})).toBeVisible();
    await expect(page.getByRole('heading',{name:'Encrypted credentials'})).toBeVisible();
    await expect(page.getByRole('navigation',{name:'Product navigation'})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  };
  await content();
  await page.screenshot({path:testInfo.outputPath('landing-desktop.png'),fullPage:true,animations:'disabled'});
  await page.setViewportSize({width:1280,height:650});
  await content();
  await page.setViewportSize({width:390,height:844});
  await content();
  await page.screenshot({path:testInfo.outputPath('landing-mobile.png'),fullPage:true,animations:'disabled'});
});

test('landing explores apps, automations and questions without external requests', async ({page})=>{
  const external: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && !['127.0.0.1','localhost'].includes(url.hostname)) external.push(url.origin);
  });
  await page.setViewportSize({width:1440,height:900});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/');
  await expect(page.getByRole('region',{name:'Supported apps'}).getByRole('listitem')).toHaveCount(29);
  await expect(page.getByText('29 apps, 211 actions, one MCP endpoint')).toBeVisible();
  const catalog=page.getByRole('list',{name:'Integrations'});
  await expect(catalog.locator('> li')).toHaveCount(29);
  const calendar=catalog.getByRole('listitem',{name:'Google Calendar'});
  await calendar.scrollIntoViewIfNeeded();
  await expect(calendar.getByText('Check availability',{exact:true})).not.toBeInViewport();
  await calendar.focus();
  await expect(calendar.getByText('Check availability',{exact:true})).toBeInViewport();
  const outlook=catalog.getByRole('listitem',{name:'Outlook'});
  await outlook.focus();
  await expect(outlook.getByText('This app can only list names today.')).toBeInViewport();
  await page.getByRole('group',{name:'App category'}).getByRole('button',{name:'Media'}).click();
  await expect(catalog.locator('> li[data-off]')).toHaveCount(27);
  const flows=page.locator('#use-cases');
  for (const [name, last] of [['New issue to Slack','Post message'],['Morning report','Create page'],['Note to task','Create task']] as const) {
    await flows.getByRole('button',{name}).click();
    await expect(flows.getByText(last,{exact:true})).toBeVisible();
  }
  await page.getByRole('navigation',{name:'Footer'}).getByRole('link',{name:'Questions'}).click();
  await expect(page).toHaveURL(/#questions/);
  await page.getByText('Do I need an AI model to run a workflow?',{exact:true}).click();
  await expect(page.getByText(/No. Triggers, transforms/)).toBeVisible();
  await page.setViewportSize({width:360,height:800});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  expect(external).toEqual([]);
});


test('unified authentication switches in place, preserves email and clears passwords and errors', async ({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/login?next=%2Fworkflows');
  await expect(page).toHaveURL(/\/auth\?mode=signin&next=%2Fworkflows/);
  await page.getByLabel('Email address').fill('switch@example.com');
  await page.locator('#login-password').fill('InvalidPassword123!');
  await page.getByRole('button',{name:'Show password'}).click();
  await expect(page.locator('#login-password')).toHaveAttribute('type','text');
  await page.getByRole('button',{name:'Switch to sign up'}).click();
  await expect(page).toHaveURL(/\/auth\?mode=signup&next=%2Fworkflows/);
  await expect(page.getByLabel('Full name')).toBeVisible();
  await expect(page.getByLabel('Email address')).toHaveValue('switch@example.com');
  await expect(page.locator('#reg-password')).toHaveValue('');
  await expect(page.locator('#reg-password')).toHaveAttribute('type','password');
  await expect(page.locator('#reg-password')).toHaveAttribute('autocomplete','new-password');
  await page.getByRole('button',{name:'Switch to sign in'}).click();
  await expect(page.getByLabel('Full name')).toHaveCount(0);
  await expect(page.locator('#login-password')).toHaveAttribute('autocomplete','current-password');
  await page.locator('#login-password').fill('InvalidPassword123!');
  await page.getByRole('form',{name:'Sign in'}).getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.locator('.ab-account-error')).toContainText('Invalid email or password');
  await page.getByRole('button',{name:'Switch to sign up'}).click();
  await expect(page.locator('.ab-account-error')).toHaveCount(0);
  await expect(page.locator('#reg-password')).toHaveValue('');
  await page.setViewportSize({width:360,height:800});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await expect(page.getByRole('heading',{name:'Create your ActionBridge account'})).toBeVisible();
  await page.goto('/register');
  await expect(page).toHaveURL(/\/auth\?mode=signup/);
});

test('account registration and subsequent login retain safe dashboard destination', async ({page})=>{
  const email='auth-switch-'+Date.now()+'@actionbridge.dev';
  await page.goto('/auth?mode=signup&next=%2Fworkflows');
  await page.getByLabel('Full name').fill('Account Test');
  await page.getByLabel('Email address').fill(email);
  await page.locator('#reg-password').fill('AccountTestPassword123!');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await expect(page).toHaveURL(/\/workflows$/);
  await page.getByRole('link',{name:'Settings',exact:true}).click();
  await page.getByRole('button',{name:'Sign out'}).click();
  await expect(page).toHaveURL(/\/auth\?mode=signin/);
  await page.goto('/auth?mode=signin&next=%2F%2Fevil.example');
  await page.getByLabel('Email address').fill(email);
  await page.locator('#login-password').fill('AccountTestPassword123!');
  await page.getByRole('form',{name:'Sign in'}).getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page).toHaveURL(/\/overview$/);
});

test('Google account entry is visible and honestly disabled without OAuth configuration',async({page})=>{await page.goto('/auth');const google=page.getByRole('button',{name:'Continue with Google'});await expect(google).toBeVisible();await expect(google).toBeDisabled();await expect(page.getByText('Google sign-in is not configured yet.')).toBeVisible();await page.getByRole('button',{name:'Switch to sign up'}).click();await expect(google).toBeVisible();});


test('workspace overview has actionable setup, real metrics and a single desktop command entry', async ({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/auth?mode=signup');
  await page.getByLabel('Full name').fill('Workspace Review');
  await page.getByLabel('Email address').fill('workspace-review-'+Date.now()+'@actionbridge.dev');
  await page.locator('#reg-password').fill('WorkspaceReview123!');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await expect(page).toHaveURL(/\/overview$/);
  const setup=page.getByRole('region',{name:'Getting Started Checklist'});
  await expect(setup.getByRole('progressbar')).toHaveAttribute('aria-valuenow','0');
  await expect(setup.getByRole('link',{name:/Connect an app/})).toHaveAttribute('href','/integrations');
  await expect(setup.getByText('0 of 29 apps connected')).toBeVisible();
  await expect(page.getByRole('region',{name:'Recent executions'}).getByText('No activity yet')).toBeVisible();
  await expect(page.getByRole('button',{name:/Search workspace/})).toHaveCount(1);
  await expect(setup.getByRole('link',{name:'Connect GitHub'})).toHaveAttribute('href','/integrations?app=github');
  await expect(setup.getByRole('link',{name:'Connect your AI client'})).toHaveAttribute('href','/mcp');
  await expect(page.getByRole('region',{name:'Automations'}).getByRole('link',{name:'Build an automation'})).toHaveAttribute('href','/workflows');
  await page.setViewportSize({width:2560,height:1440});
  await expect(page.locator('#main-content')).toBeVisible();
  expect(await page.locator('#main-content').evaluate(el=>el.getBoundingClientRect().width)).toBeGreaterThan(1480);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  await page.getByRole('button',{name:'Toggle theme'}).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await page.getByRole('button',{name:'Open navigation'}).click();
  await expect(page.getByRole('dialog',{name:'Navigation menu'})).toBeVisible();
  await page.getByRole('dialog',{name:'Navigation menu'}).getByRole('link',{name:'Automations',exact:true}).click();
  await expect(page).toHaveURL(/\/workflows$/);
  await expect(page.getByRole('heading',{name:'Automations',exact:true})).toBeVisible();
});


test('slow session verification shows safe feedback and redirects a rejected session', async ({page}) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/auth/me?view=identity', async route => {
    await gate;
    await route.fulfill({status:401,json:{error:{code:'UNAUTHORIZED',message:'Session expired'}}});
  });
  try {
    await page.goto('/overview');
    await expect(page.getByRole('heading',{name:'Home',exact:true})).toBeVisible();
    await expect(page.getByText('Verifying session...')).toHaveCount(0);
    await expect(page.getByRole('navigation',{name:'Primary Navigation'})).toBeVisible();
    await expect(page.locator('header.ab-workspace-header').getByRole('status')).toHaveText('Connecting');
    await expect(page.getByText('Loading workspace…',{exact:true})).toHaveCount(0);
    await expect(page.locator('header.ab-workspace-header').getByRole('status')).toHaveText('Server starting',{timeout:8000});
    await expect(page.getByRole('region',{name:'Getting Started Checklist'})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Sign out'})).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page).toHaveURL(/\/auth\?mode=signin/);
  await expect(page.getByRole('heading',{name:'Sign in to ActionBridge'})).toBeVisible();
});

test('authentication uses its own policy illustration, not the landing demo', async ({page}) => {
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/auth?mode=signup');
  await expect(page.getByRole('complementary',{name:'Workspace access controls'})).toBeVisible();
  await expect(page.getByText('Illustrative access policy',{exact:true})).toBeVisible();
  await expect(page.locator('.ab-account-art .lp-window')).toHaveCount(0);
});


test('account mode changes keep the same frame, panel and desktop card dimensions', async ({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await page.route('**/api/auth/google/status',route=>route.fulfill({json:{enabled:true,origin:'http://127.0.0.1:3000'}}));
  await page.goto('/auth?mode=signin');
  await expect(page.getByRole('heading',{name:'Sign in to ActionBridge'})).toBeVisible();
  const card=page.locator('.ab-account-card');
  const art=page.getByRole('complementary',{name:'Workspace access controls'});
  await expect(art).toBeVisible();
  const original=await card.boundingBox();
  await art.evaluate(el=>el.setAttribute('data-test-retained','true'));
  await page.getByLabel('Email address').fill('layout@example.com');
  await page.getByRole('button',{name:'Switch to sign up'}).click();
  await expect(page.getByLabel('Full name')).toBeVisible();
  await expect(page.getByRole('heading',{name:'Create your ActionBridge account'})).toBeVisible();
  await expect(art).toHaveAttribute('data-test-retained','true');
  await expect(page.getByLabel('Email address')).toHaveValue('layout@example.com');
  const signup=await card.boundingBox();
  expect(original).not.toBeNull();
  expect(signup).not.toBeNull();
  expect(Math.abs(signup!.height-original!.height)).toBeLessThanOrEqual(2);
  expect(Math.abs(signup!.y-original!.y)).toBeLessThanOrEqual(2);
  await expect(page.getByRole('button',{name:'Create account',exact:true})).toBeInViewport();
  await page.getByRole('button',{name:'Switch to sign in'}).click();
  await expect(page.getByRole('heading',{name:'Sign in to ActionBridge'})).toBeVisible();
  await expect(art).toHaveAttribute('data-test-retained','true');
  await page.setViewportSize({width:1280,height:800});
  await page.getByRole('button',{name:'Switch to sign up'}).click();
  await expect(page.getByRole('button',{name:'Create account',exact:true})).toBeInViewport();
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await page.goto('/auth?mode=signup');
  await expect(page.getByRole('heading',{name:'Create your ActionBridge account'})).toBeVisible();
});


test('interactive controls use pointer cursors without mislabeling text inputs or disabled buttons', async ({page})=>{
  await page.goto('/');
  await expect(page.getByRole('button',{name:'Toggle theme'})).toHaveCSS('cursor','pointer');
  await expect(page.getByRole('group',{name:'AI client'}).getByRole('button').first()).toHaveCSS('cursor','pointer');
  await expect(page.getByRole('link',{name:'Create account'}).first()).toHaveCSS('cursor','pointer');
  await page.goto('/auth?mode=signin');
  await expect(page.getByRole('button',{name:'Switch to sign up'})).toHaveCSS('cursor','pointer');
  await expect(page.getByRole('button',{name:'Show password'})).toHaveCSS('cursor','pointer');
  await expect(page.getByLabel('Email address')).toHaveCSS('cursor','text');
  await expect(page.getByRole('button',{name:'Continue with Google'})).toBeDisabled();
  await expect(page.getByRole('button',{name:'Continue with Google'})).toHaveCSS('cursor','not-allowed');
});


test('sign-in handoff and overview use compact reads while a secondary request fails', async ({page}) => {
  await page.goto('/auth?mode=signup');
  await page.getByLabel('Full name').fill('Overview performance');
  await page.getByLabel('Email address').fill('overview-perf-'+Date.now()+'@actionbridge.dev');
  await page.locator('#reg-password').fill('OverviewPerformance123!');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let failActivity = true;
  await page.route('**/api/activity?limit=12&view=summary', async route => {
    if (!failActivity) return route.continue();
    await gate;
    await route.fulfill({ status: 503, json: { error: { message: 'Recent activity unavailable' } } });
  });
  const requests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/')) requests.push(path);
  });
  try {
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    const setup = page.getByRole('region', { name: 'Getting Started Checklist' });
    await expect(setup.getByText('0 of 29 apps connected')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Recent activity' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'No activity yet' })).toHaveCount(0);
    expect(requests.filter(path => path === '/api/workspace/overview')).toHaveLength(1);
    expect(requests.filter(path => path === '/api/workspace/status')).toHaveLength(1);
    expect(requests).not.toContain('/api/auth/me');
    expect(requests).not.toContain('/api/mcp/tokens');
  } finally { release(); }
  const activity = page.getByRole('region', { name: 'Recent executions' });
  await expect(activity.getByRole('alert')).toHaveText(/Recent activity unavailable/);
  failActivity = false;
  await activity.getByRole('button', { name: 'Retry' }).click();
  await expect(activity.getByRole('heading', { name: 'No activity yet' })).toBeVisible();
});

test('settings renders verified profile while the first session list is delayed after reload', async ({page})=>{
  await page.goto('/auth?mode=signup&next=%2Fsettings');
  await page.getByLabel('Full name').fill('Settings Review');
  await page.getByLabel('Email address').fill('settings-review-'+Date.now()+'@actionbridge.dev');
  await page.locator('#reg-password').fill('SettingsReview123!');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Account Profile'})).toBeVisible();
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  let meRequests=0;
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/auth/me')meRequests++;});
  await page.route('**/api/auth/sessions',async route=>{await gate;await route.continue();});
  try {
    await page.reload();
    await expect(page.getByRole('heading',{name:'Account Profile'})).toBeVisible();
    await expect(page.getByText('Loading browser sessions…')).toBeVisible();
    await expect(page.getByTestId('profile-avatar')).toHaveCSS('background-image','none');
    await expect(page.getByTestId('profile-avatar')).toHaveText('SR');
    await expect(page.getByRole('button',{name:'Delete Account & All Data'})).toBeDisabled();
    expect(meRequests).toBe(1);
  } finally {release();}
  await expect(page.getByText('Loading browser sessions…')).toBeHidden();
  await expect(page.getByRole('button',{name:'Revoke',exact:true}).first()).toBeVisible();
});


test('refresh starts route reads before session verification completes without exposing private content',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/auth?mode=signup&next=%2Fsettings');
  await page.getByLabel('Full name').fill('Startup Review');
  await page.getByLabel('Email address').fill('startup-review-'+Date.now()+'@actionbridge.dev');
  await page.locator('#reg-password').fill('StartupReview123!');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Account Profile'})).toBeVisible();
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/auth/me?view=identity',async route=>{await gate;await route.continue();});
  let reads=0;
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/auth/sessions')reads++;});
  try {
    await page.reload();
    await expect(page.getByRole('navigation',{name:'Primary Navigation'})).toBeVisible();
    await expect(page.getByRole('heading',{name:'Settings',exact:true})).toBeVisible();
    await expect.poll(()=>reads).toBe(1);
    await expect(page.getByRole('heading',{name:'Account Profile'})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Sign out'})).toHaveCount(0);
  } finally {release();}
  await expect(page.getByRole('heading',{name:'Account Profile'})).toBeVisible();
  await expect(page.getByText('Loading browser sessions…')).toBeHidden();
  expect(reads).toBe(1);
});


test('first visit prefetches workflows on sidebar intent and keeps real controls visible',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Prefetch Review');
  await page.locator('#reg-email').fill('prefetch-'+Date.now()+'@actionbridge.dev');
  await page.locator('#reg-password').fill('PrefetchReview123!');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Home',exact:true})).toBeVisible();
  await expect(page.locator('header.ab-workspace-header').getByRole('status')).toHaveText('Platform operational');
  const link=page.getByRole('navigation',{name:'Primary Navigation'}).getByRole('link',{name:'Automations'});
  const templates=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/workflows/templates' && response.ok());
  await link.hover();
  await templates;
  await link.click();
  await expect(page.getByRole('heading',{name:'Automations',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'New automation'})).toBeVisible();
  await expect(page.getByRole('region',{name:'Your automations'})).toBeVisible();
  await expect(page.getByText('Loading workspace data…',{exact:true})).toHaveCount(0);
});


test('authenticated homepage handoff verifies identity only once', async ({page}) => {
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Handoff Review');
  await page.locator('#reg-email').fill('handoff-'+Date.now()+'@actionbridge.dev');
  await page.locator('#reg-password').fill('HandoffReview123!');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await expect(page.getByRole('region',{name:'Getting Started Checklist'}).getByText('0 of 29 apps connected')).toBeVisible();
  let checks = 0;
  page.on('request',request=>{ if(new URL(request.url()).pathname==='/api/auth/me') checks++; });
  await page.goto('/');
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole('region',{name:'Getting Started Checklist'}).getByText('0 of 29 apps connected')).toBeVisible();
  expect(checks).toBe(1);
});

test('measure hard loads and warm navigation across every workspace route', async ({page}, testInfo) => {
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Benchmark Review');
  await page.locator('#reg-email').fill('benchmark-'+Date.now()+'@actionbridge.dev');
  await page.locator('#reg-password').fill('BenchmarkReview123!');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await expect(page.getByRole('region',{name:'Getting Started Checklist'}).getByText('0 of 29 apps connected')).toBeVisible();
  const routes = [
    {path:'/overview',label:'Home',heading:'Home',api:'/api/workspace/overview'},
    {path:'/integrations',label:'Apps',heading:'Apps',api:'/api/integrations'},
    {path:'/mcp',label:'AI clients',heading:'AI clients',api:'/api/mcp/endpoints'},
    {path:'/explorer',label:'Try a tool',heading:'Try a tool',api:'/api/tools'},
    {path:'/workflows',label:'Automations',heading:'Automations',api:'/api/workflows'},
    {path:'/approvals',label:'Approvals',heading:'Approvals',api:'/api/approvals'},
    {path:'/activity',label:'Activity',heading:'Activity',api:'/api/activity'},
    {path:'/settings',label:'Settings',heading:'Settings',api:'/api/auth/sessions'},
  ];
  const results: Array<Record<string,string|number>> = [];
  for (const item of routes) {
    const started = performance.now();
    const data = page.waitForResponse(response=>new URL(response.url()).pathname===item.api && response.ok());
    const identity = page.waitForResponse(response=>new URL(response.url()).pathname==='/api/auth/me' && response.ok());
    await page.goto(item.path,{waitUntil:'domcontentloaded'});
    await expect(page.getByRole('heading',{name:item.heading,exact:true})).toBeVisible();
    const headingMs = Math.round(performance.now()-started);
    await Promise.all([data,identity]);
    await expect(page.getByRole('button',{name:'Sign out'})).toBeVisible();
    results.push({mode:'hard document load',route:item.path,headingMs,verifiedDataMs:Math.round(performance.now()-started)});
  }
  let documentRequests=0;
  let sessionChecks=0;
  page.on('request',request=>{
    if(request.resourceType()==='document') documentRequests++;
    if(new URL(request.url()).pathname==='/api/auth/me') sessionChecks++;
  });
  for (const item of routes) {
    const started=performance.now();
    await page.getByRole('navigation',{name:'Primary Navigation'}).getByRole('link',{name:item.label,exact:true}).click();
    await expect(page).toHaveURL(new RegExp(item.path+'$'));
    await expect(page.getByRole('heading',{name:item.heading,exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Sign out'})).toBeVisible();
    await expect(page.getByText('Verifying session...',{exact:true})).toHaveCount(0);
    await expect(page.getByText('Loading workspace data…',{exact:true})).toHaveCount(0);
    results.push({mode:'warm shell navigation',route:item.path,headingMs:Math.round(performance.now()-started)});
  }
  expect(documentRequests).toBe(0);
  expect(sessionChecks).toBe(0);
  const report=JSON.stringify({environment:'CI production build; local API, not hosted cold start',results},null,2);
  await testInfo.attach('workspace-performance.json',{body:report,contentType:'application/json'});
  console.log('WORKSPACE_BENCHMARK '+JSON.stringify(results));
});

test('registered GitHub webhook setup displays a one-time secret and supports revocation',async({page})=>{
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Webhook Operator');
  await page.locator('#reg-email').fill(`webhook-setup-${Date.now()}@actionbridge.dev`);
  await page.locator('#reg-password').fill('E2EStrongPassword123!');
  await page.getByRole('button',{name:'Create account'}).click();
  await expect(page).toHaveURL(/\/overview/);
  let active=false,registered=0,revoked=0;
  const subscription={id:'01ab3e88-238b-404e-8f9c-d399b12349cd',workflowId:'workflow',repositoryId:'12345',repositoryName:'acme/project',url:'https://example.com/api/webhooks/github/01ab3e88-238b-404e-8f9c-d399b12349cd',createdAt:new Date().toISOString(),lastVerifiedAt:new Date().toISOString()};
  const plainToken='a'.repeat(64);
  await page.route('**/api/workflows/*/github-webhook',route=>{
    const method=route.request().method();
    if(method==='POST'){expect(route.request().postDataJSON()).toEqual({repository:'acme/project'});active=true;registered++;return route.fulfill({status:201,json:{subscription,plainToken}});}
    if(method==='DELETE'){active=false;revoked++;return route.fulfill({json:{ok:true}});}
    return route.fulfill({json:{subscription:active?subscription:null}});
  });
  await page.getByRole('navigation',{name:'Primary Navigation'}).getByRole('link',{name:'Automations',exact:true}).click();
  await page.getByRole('button',{name:'New automation'}).click();
  await page.getByLabel('Automation name').fill('Registered GitHub');
  await page.getByLabel('This happens').selectOption('webhook_github');
  await page.getByLabel('GitHub source',{exact:true}).selectOption('registered');
  await page.getByRole('button',{name:'Save automation'}).click();
  await page.getByRole('button',{name:'Manage webhook'}).click();
  await page.getByLabel('GitHub repository (owner/name)').fill('acme/project');
  await page.getByRole('button',{name:'Verify repository and generate webhook'}).click();
  await expect(page.getByLabel('Signing secret',{exact:false})).toHaveValue(plainToken);
  await expect(page.getByLabel('Payload URL')).toHaveValue(subscription.url);
  await page.getByRole('button',{name:'Close setup'}).click();
  await page.getByRole('button',{name:'Manage webhook'}).click();
  await expect(page.getByLabel('Payload URL')).toBeVisible();
  await expect(page.getByLabel('Signing secret',{exact:false})).toHaveCount(0);
  await page.getByRole('button',{name:'Revoke endpoint'}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Revoke',exact:true}).click();
  await expect(page.getByRole('button',{name:'Verify repository and generate webhook'})).toBeVisible();
  expect(registered).toBe(1);expect(revoked).toBe(1);
});

test('expanded provider directory filters apps and preserves an honest connection state on desktop and mobile', async ({ page }, testInfo) => {
  await page.setViewportSize({width:1440,height:1000});
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Provider Directory');
  await page.locator('#reg-email').fill(`directory-${Date.now()}@actionbridge.dev`);
  await page.locator('#reg-password').fill('E2EStrongPassword123!');
  await page.getByRole('button',{name:'Create account'}).click();
  await page.getByRole('navigation',{name:'Primary Navigation'}).getByRole('link',{name:'Apps',exact:true}).click();
  const discord=page.getByRole('article',{name:'Discord',exact:true});
  const todoist=page.getByRole('article',{name:'Todoist',exact:true});
  const drive=page.getByRole('article',{name:'Google Drive',exact:true});
  await expect(discord).toBeVisible();
  await expect(todoist).toBeVisible();
  await expect(drive.getByText('Setup required',{exact:true})).toBeVisible();
  await drive.getByRole('button',{name:'Details Google Drive'}).click();
  const driveDetails=page.getByRole('dialog',{name:'Connect Google Drive'});
  await expect(driveDetails.getByRole('button',{name:'OAuth unavailable'})).toBeDisabled();
  await driveDetails.getByRole('button',{name:'Close'}).click();
  await discord.getByRole('button',{name:'Connect Discord'}).click();
  const discordDetails=page.getByRole('dialog',{name:'Connect Discord'});
  await expect(discordDetails.getByLabel('Official Token / API Key')).toBeVisible();
  await expect(discordDetails.getByRole('button',{name:'OAuth unavailable'})).toHaveCount(0);
  await discordDetails.getByRole('button',{name:'Close'}).click();
  await page.screenshot({path:testInfo.outputPath('directory-desktop.png'),fullPage:true});
  await page.getByRole('button',{name:'Communication',exact:true}).click();
  await expect(discord).toBeVisible();
  await expect(todoist).toHaveCount(0);
  await page.getByRole('button',{name:'All apps'}).click();
  await page.getByRole('searchbox',{name:'Search apps'}).fill('todoist');
  await expect(todoist).toBeVisible();
  await expect(discord).toHaveCount(0);
  await todoist.getByRole('button',{name:'Connect Todoist'}).click();
  const modal=page.getByRole('dialog',{name:'Connect Todoist'});
  await expect(modal.getByLabel('Authentication Method')).toHaveValue('pat');
  await modal.getByRole('button',{name:'Cancel'}).click();
  await page.getByRole('searchbox',{name:'Search apps'}).fill('');
  await page.setViewportSize({width:390,height:844});
  await expect(discord).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath('directory-mobile.png'),fullPage:true});
  await discord.getByRole('button',{name:'Connect Discord'}).click();
  await discordDetails.getByRole('button',{name:'Inspect capabilities & scopes'}).click();
  await expect(discordDetails.getByText('discord_send_message',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});

test('cross-tab sign-out hides the old private workspace before revalidating identity', async ({page, context}) => {
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Cross Tab Operator');
  await page.locator('#reg-email').fill('cross-tab-'+Date.now()+'@actionbridge.dev');
  await page.locator('#reg-password').fill('CrossTabPassword123!');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await expect(page.getByRole('region',{name:'Getting Started Checklist'})).toBeVisible();
  const other=await context.newPage();
  await other.goto('/overview');
  await expect(other.getByRole('region',{name:'Getting Started Checklist'})).toBeVisible();
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  let checks=0;
  await other.route('**/api/auth/me?view=identity',async route=>{checks++;await gate;await route.continue();});
  try {
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await expect(page).toHaveURL(/\/auth\?mode=signin/);
    await expect.poll(()=>checks).toBeGreaterThan(0);
    await expect(other.getByRole('region',{name:'Getting Started Checklist'})).toHaveCount(0);
    await expect(other.getByRole('button',{name:'Sign out'})).toHaveCount(0);
  } finally {release();}
  await expect(other).toHaveURL(/\/auth\?mode=signin/);
  await other.close();
});

test('an unexpected successful HTTP response is surfaced as a recoverable error', async ({page}) => {
  await page.goto('/auth?mode=signup');
  await page.locator('#reg-name').fill('Recovery Operator');
  await page.locator('#reg-email').fill('recovery-'+Date.now()+'@actionbridge.dev');
  await page.locator('#reg-password').fill('RecoveryPassword123!');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await expect(page.getByRole('region',{name:'Getting Started Checklist'})).toBeVisible();
  const intercept = async (route:import('@playwright/test').Route)=>route.fulfill({status:200,contentType:'text/html',body:'<html>Unexpected proxy response</html>'});
  await page.route('**/api/integrations', intercept);
  await page.getByRole('navigation',{name:'Primary Navigation'}).getByRole('link',{name:'Apps',exact:true}).click();
  await expect(page.getByText('The server returned an unexpected response. Try again shortly.')).toBeVisible();
  await expect(page.getByRole('article',{name:'Discord'})).toHaveCount(0);
  await page.unroute('**/api/integrations',intercept);
  await page.getByRole('button',{name:'Refresh providers'}).click();
  await expect(page.getByRole('article',{name:'Discord',exact:true})).toBeVisible();
});

test('MCP requests reach the API while browser navigation keeps the dashboard', async ({request}) => {
  const dashboard = await request.get('/mcp', {headers:{Accept:'text/html'}});
  expect(dashboard.headers()['content-type']).toContain('text/html');
  const init = await request.post('/mcp', {
    headers:{Accept:'application/json, text/event-stream'},
    data:{jsonrpc:'2.0', id:1, method:'initialize', params:{}},
  });
  expect(init.status()).toBe(401);
  expect(init.headers()['www-authenticate']).toContain('resource_metadata');
  const stream = await request.get('/mcp', {headers:{Accept:'text/event-stream'}});
  expect(stream.status()).toBe(401);
  const ready = await request.get('/ready/automation');
  expect(ready.status()).toBe(503);
  expect(await ready.json()).toMatchObject({automation:'local',ready:false});
});
