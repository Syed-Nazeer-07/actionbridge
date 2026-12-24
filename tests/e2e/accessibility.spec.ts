import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

async function assertAccessible(page: Page, screen: string) {
  const report = await new AxeBuilder({ page })
    .withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa'])
    .analyze();
  expect(report.violations.map(v => ({
    rule: v.id, impact: v.impact, elements: v.nodes.map(n => n.target),
  })), screen).toEqual([]);
}

test('automated WCAG A/AA checks across the public site and authenticated workspace', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({width:1440,height:900});
  await page.emulateMedia({reducedMotion:'reduce',colorScheme:'light'});
  await page.goto('/');
  await expect(page.getByRole('heading',{name:/Connect your tools/})).toBeVisible();
  await assertAccessible(page,'Landing');
  const response = await page.request.get('/');
  expect(response.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(response.headers()['x-frame-options']).toBe('DENY');
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
  await page.goto('/auth?mode=signup');
  await assertAccessible(page,'Sign up');
  await page.locator('#reg-name').fill('Accessibility Tester');
  await page.locator('#reg-email').fill('audit-accessibility-'+Date.now()+'@example.test');
  await page.locator('#reg-password').fill('StrongPassword123!');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await expect(page.getByRole('region',{name:'Workspace metrics'}).getByText('0 / 16')).toBeVisible();
  await assertAccessible(page,'Overview');
  const nav=page.getByRole('navigation',{name:'Primary Navigation'});
  const screens=[
    {label:'Integrations',heading:'Integrations',ready:()=>page.getByRole('article',{name:'Discord',exact:true})},
    {label:'MCP Server',heading:'MCP Server',ready:()=>page.getByLabel('Enable github_create_issue')},
    {label:'Tool Explorer',heading:'Tool Explorer',ready:()=>page.getByRole('button',{name:/github_list_repositories/})},
    {label:'Workflows',heading:'Workflows',ready:()=>page.getByRole('heading',{name:'Workflows',exact:true})},
    {label:'Approvals',heading:'Action Approvals',ready:()=>page.getByRole('heading',{name:'Action Approvals',exact:true})},
    {label:'Activity',heading:'Activity Log',ready:()=>page.getByRole('heading',{name:'Activity Log',exact:true})},
    {label:'Settings',heading:'Settings',ready:()=>page.getByRole('heading',{name:'Account Profile'})},
  ];
  for(const screen of screens) {
    await nav.getByRole('link',{name:screen.label,exact:true}).click();
    await expect(page.getByRole('heading',{name:screen.heading,exact:true})).toBeVisible();
    await expect(screen.ready()).toBeVisible();
    await assertAccessible(page,screen.label);
  }
  await nav.getByRole('link',{name:'Integrations',exact:true}).click();
  const discord=page.getByRole('article',{name:'Discord',exact:true});
  await expect(discord).toBeVisible();
  await page.getByRole('button',{name:'Toggle theme'}).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await assertAccessible(page,'Dark integration directory');
  await discord.getByRole('button',{name:'Connect Token / Key'}).click();
  const credentials=page.getByRole('dialog',{name:'Connect Discord'});
  await expect(credentials).toBeVisible();
  await assertAccessible(page,'Credential dialog');
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog',{name:'Command palette'})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(credentials).toBeHidden();
  await page.keyboard.press('Control+k');
  const palette=page.getByRole('dialog',{name:'Command palette'});
  await expect(palette.getByRole('textbox',{name:'Search commands'})).toBeFocused();
  await assertAccessible(page,'Command palette');
  await palette.getByRole('button',{name:'Close command palette'}).click();
  await expect(palette).toBeHidden();
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'Open navigation'}).click();
  await expect(page.getByRole('dialog',{name:'Navigation menu'})).toBeVisible();
  await assertAccessible(page,'Mobile navigation');
  await page.setViewportSize({width:2560,height:1440});
  await expect(page.getByRole('dialog',{name:'Navigation menu'})).toBeHidden();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
