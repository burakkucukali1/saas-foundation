import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  languageButton,
  NORTH,
  pickLanguage,
  sidebar,
  signInAs,
  signInAsAlice,
  SOUTH,
  still,
  WEST,
} from './support.ts';

// The signed-in app's frame (docs/adr/0051) as a viewer uses it: the sidebar open, as icons and in a
// phone's sheet, the header's title and the user's menu, and the pages it adds.

const sidebarCookie = `__Host-${process.env['PROJECT_NAME'] ?? ''}-sidebar`;
const PHONE = { width: 360, height: 740 };

/** Two frames later: what a hover or a focus would have opened is there. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
}

/** Reloads until the name is there: a slow Keycloak leaves the username (docs/adr/0051). */
async function expectFullName(page: Page): Promise<void> {
  const button = page.getByTestId('header-user');
  await expect(async () => {
    await page.reload();
    await expect(button).toContainText('Alice Example', { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await expect(button).toHaveAttribute('data-ready', 'true');
}

/** The page passes axe and is no wider than the window. */
async function expectAccessible(page: Page, what: string): Promise<void> {
  await still(page);
  // An open menu is a popup of its button in a portal, outside the landmarks (docs/adr/0043).
  const results = await new AxeBuilder({ page })
    .exclude('[data-radix-popper-content-wrapper]')
    .analyze();
  expect(
    results.violations.map((each) => `${each.id}: ${each.help}`),
    what,
  ).toEqual([]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    what,
  ).toBeLessThan(1);
}

function watchViolations(page: Page): string[] {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text());
  });
  return violations;
}

test('the sidebar names the workspace, groups its pages and marks the one shown, which the header names', async ({
  page,
  baseURL,
}) => {
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  const column = sidebar(page);
  await expect(column.getByRole('link', { name: 'SaaS Foundation' })).toHaveAttribute(
    'href',
    '/app',
  );
  await expect(column.getByTestId('workspace-name')).toHaveText(NORTH.name);
  await expect(column.locator('[data-slot="avatar"]')).toHaveText('N');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('heading')).toHaveText(['General', 'Workspace', 'Manage']);
  await expect(nav.getByRole('link')).toHaveText([
    'Home',
    'Overview',
    'Projects',
    'Members',
    'Roles',
    'Activity',
    'Billing',
    'Settings',
  ]);
  await expect(nav.getByRole('link').locator('svg')).toHaveCount(8);

  const title = page.getByRole('banner').getByTestId('page-title');
  const pages = [
    ['Projects', '/projects'],
    ['Members', '/members'],
    ['Roles', '/roles'],
    ['Activity', '/activity'],
    ['Billing', '/billing'],
    ['Settings', '/settings/general'],
    ['Overview', ''],
  ] as const;
  for (const [name, path] of pages) {
    const link = nav.getByRole('link', { name });
    await link.click();
    await expect(page).toHaveURL(`${String(baseURL)}/t/${NORTH.slug}${path}`);
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(title).toHaveText(name);
  }
  await nav.getByRole('link', { name: 'Home' }).click();
  await expect(title).toHaveText('Home');
});

test('collapsed, the sidebar shows icons with tooltips, works from the keyboard, and stays so', async ({
  page,
  context,
  baseURL,
}) => {
  const violations = watchViolations(page);
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  // The buttons work once React has attached their handlers.
  await languageButton(page, 'Language');
  const menu = page.getByRole('button', { name: 'Menu' });
  const column = sidebar(page);
  const projects = column.getByRole('link', { name: 'Projects' });
  const tooltip = page.locator('[data-slot="tooltip-content"]');
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(menu).toHaveAttribute('aria-controls', 'app-sidebar');
  await still(page);
  const wide = (await column.boundingBox())?.width ?? 0;
  await projects.hover();
  await settled(page);
  await expect(tooltip).toHaveCount(0);

  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await still(page);
  expect((await column.boundingBox())?.width ?? wide).toBeLessThan(wide / 3);
  const [cookie] = (await context.cookies(String(baseURL))).filter(
    (entry) => entry.name === sidebarCookie,
  );
  expect(cookie).toMatchObject({ value: 'collapsed', secure: true, sameSite: 'Lax', path: '/' });
  // The links keep their names, and say them beside the icon under the pointer and the focus.
  await projects.hover();
  await expect(tooltip).toContainText('Projects');
  await page.mouse.move(600, 400, { steps: 5 });
  await expect(tooltip).toHaveCount(0);
  await column.getByRole('link', { name: 'Overview' }).focus();
  await page.keyboard.press('Tab');
  await expect(projects).toBeFocused();
  await expect(tooltip.filter({ hasText: 'Projects' })).toBeVisible();
  // The one of the link before has faded out.
  await expect(tooltip).toHaveCount(1);
  await expect(column.getByTestId('upgrade')).toBeVisible();
  await expectAccessible(page, 'collapsed');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('projects-empty')).toBeVisible();
  // The select of workspaces has no room among icons.
  await expect(column.getByRole('combobox')).toHaveCount(0);

  // A new page renders it collapsed at once.
  await page.reload();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  expect((await column.boundingBox())?.width ?? wide).toBeLessThan(wide / 3);
  await languageButton(page, 'Language');
  await menu.focus();
  await page.keyboard.press('Space');
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(column.getByRole('combobox', { name: 'Switch workspace' })).toBeVisible();
  await page.reload();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  expect(violations).toEqual([]);
});

test('on a phone the sidebar is a sheet: it traps the focus, and closes by key, link and workspace', async ({
  page,
}) => {
  const violations = watchViolations(page);
  await page.setViewportSize(PHONE);
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  await languageButton(page, 'Language');
  await expect(sidebar(page)).toBeHidden();
  const menu = page.getByRole('button', { name: 'Menu' });
  const sheet = page.getByRole('dialog', { name: 'Sidebar' });
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expectAccessible(page, 'closed');

  await menu.click();
  await expect(sheet).toBeVisible();
  await expectAccessible(page, 'open');
  // The page behind neither scrolls nor takes the focus.
  await expect(page.locator('body')).toHaveCSS('overflow', 'hidden');
  for (let step = 0; step < 14; step += 1) {
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null),
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(menu).toBeFocused();

  // Pages, and another workspace. The page shown is marked here too.
  await menu.click();
  await sheet.getByRole('link', { name: 'Projects' }).click();
  await expect(page.getByTestId('projects-empty')).toBeVisible();
  await expect(sheet).toBeHidden();
  await menu.click();
  await sheet.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  await expect(sheet).toBeHidden();
  await menu.click();
  await sheet.getByRole('link', { name: 'Members' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();
  for (const [from, to] of [
    ['Members', 'Roles'],
    ['Roles', 'Activity'],
  ] as const) {
    await menu.click();
    await expect(sheet.locator('[aria-current="page"]')).toHaveText([from]);
    await sheet.getByRole('link', { name: to }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: to })).toBeVisible();
  }
  await menu.click();
  await expect(sheet.locator('[aria-current="page"]')).toHaveText(['Activity']);
  await expect(sheet.locator('[aria-current="page"]')).not.toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  await sheet.getByRole('combobox', { name: 'Switch workspace' }).selectOption(SOUTH.slug);
  await expect(page.getByTestId('tenant-name')).toHaveText(SOUTH.name);
  await expect(sheet).toBeHidden();

  // Made wide, the window shows the column instead.
  await menu.click();
  await expect(sheet).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(sheet).toBeHidden();
  await expect(sidebar(page)).toBeVisible();
  expect(violations).toEqual([]);

  // Signing out from the sheet.
  await page.setViewportSize(PHONE);
  await menu.click();
  await sheet.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
});

test("the user's menu says who is signed in, leads to the profile and the workspaces, and signs out", async ({
  page,
  baseURL,
}) => {
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  const button = page.getByRole('banner').getByTestId('header-user');
  await expectFullName(page);
  // It points down, and up while the menu is open.
  const chevron = button.locator('svg');
  await expect(chevron).toHaveCSS('rotate', 'none');
  await expect(button).toContainText('Alice Example');
  await expect(button).toContainText('alice@example.test');
  await expect(button.locator('[data-slot="avatar"]')).toHaveText('AE');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(chevron).toHaveCSS('rotate', '180deg');
  const menu = page.getByRole('menu');
  await expect(menu).toContainText('alice@example.test');
  const items = menu.getByRole('menuitem');
  await expect(items).toHaveText(['Profile', 'Go to workspaces', 'Sign out']);
  await expect(items.locator('svg')).toHaveCount(3);
  await expect(menu.getByRole('separator')).toHaveCount(2);
  await still(page);
  const results = await new AxeBuilder({ page })
    .include('[data-slot="dropdown-menu-content"]')
    .disableRules(['region'])
    .analyze();
  expect(results.violations.map((each) => `${each.id}: ${each.help}`)).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();
  await expect(chevron).toHaveCSS('rotate', 'none');
  await page.keyboard.press('Enter');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`${String(baseURL)}/account`);
  await expect(page.getByTestId('page-title')).toHaveText('Settings');
  await button.click();
  await menu.getByRole('menuitem', { name: 'Go to workspaces' }).click();
  await expect(page.getByTestId('tenant-list')).toBeVisible();
  await button.click();
  await menu.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}/`);
  await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
});

test('a long name, address and workspace are cut off, and move nothing', async ({ page }) => {
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  const button = page.getByTestId('header-user');
  await expect(button).toHaveAttribute('data-ready', 'true');
  const cut = async (texts: Locator, count: number): Promise<void> => {
    await expect(texts).toHaveCount(count);
    for (const text of await texts.all()) {
      const { shown, whole } = await text.evaluate((element) => {
        element.textContent = 'fictional'.repeat(14);
        return { shown: element.clientWidth, whole: element.scrollWidth };
      });
      expect(whole).toBeGreaterThan(shown);
    }
  };
  await cut(sidebar(page).getByTestId('workspace-name'), 1);
  await cut(button.locator('.truncate'), 2);
  expect((await button.boundingBox())?.width ?? 0).toBeLessThanOrEqual(224);
  await button.click();
  const menu = page.getByRole('menu');
  await still(page);
  const width = (await menu.boundingBox())?.width ?? 0;
  await cut(menu.locator('.truncate'), 2);
  expect((await menu.boundingBox())?.width).toBe(width);
  for (const size of [{ width: 1280, height: 720 }, PHONE]) {
    await page.setViewportSize(size);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThan(1);
  }
});

test('a tab left open follows when someone else signs in in another one', async ({
  page,
  context,
}) => {
  // Alice's tab, without a page load from here on. What it learned is hers.
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  const activity = sidebar(page).locator(`a[href="/t/${NORTH.slug}/activity"]`);
  await expect(activity).toBeVisible();
  await sidebar(page).getByRole('link', { name: 'Home' }).click();
  await expect(page.getByTestId('tenant-list')).toBeVisible();
  let loads = 0;
  page.on('load', () => {
    loads += 1;
  });
  await page.evaluate(() => {
    new BroadcastChannel('viewer').onmessage = () => {
      document.body.dataset['heard'] = 'yes';
    };
  });

  // Another tab of hers changes nothing.
  const other = await context.newPage();
  await other.goto('/app');
  await expect(page.locator('body[data-heard]')).toHaveCount(1);

  // Bob signs in there: her tab becomes his, with nothing of hers left.
  await sidebar(other).getByRole('button', { name: 'Sign out' }).click();
  await expect(other.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
  await signInAs(other, 'bob', '/app');
  await expect(other.getByTestId('header-user')).toContainText('bob', { ignoreCase: true });
  await expect(page.getByTestId('header-user')).toContainText('bob', { ignoreCase: true });
  await expect(page.getByTestId('header-user')).toHaveAttribute('data-ready', 'true');
  await expect(activity).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('alice', { ignoreCase: true });
  // Once, for bob: the other tab of alice's did not load it again.
  expect(loads).toBe(1);

  // A page the browser kept for its back button loads again too.
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await expect.poll(() => loads).toBe(2);
});

test('the skip link leads past the sidebar and the header', async ({ page }) => {
  await signInAsAlice(page, `/t/${NORTH.slug}/projects`);
  await expect(page.getByTestId('projects-empty')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#content')).toBeFocused();
});

test("another tenant's pages and permissions are not found, and visitors sign in first", async ({
  page,
  request,
  baseURL,
}) => {
  const pages = ['projects', 'members', 'roles', 'activity', 'billing'];
  for (const path of pages) {
    const answer = await page.request.get(`/t/${WEST.slug}/${path}`, { maxRedirects: 0 });
    expect(answer.status(), path).toBe(303);
  }
  await signInAs(page, 'alice', `/t/${NORTH.slug}/projects`);
  await expect(page).toHaveURL(`${String(baseURL)}/t/${NORTH.slug}/projects`);
  await expect(page.getByTestId('projects-empty')).toContainText('No projects yet');
  for (const path of pages) {
    expect((await page.goto(`/t/${WEST.slug}/${path}`))?.status(), path).toBe(404);
    await expect(page.locator('body')).not.toContainText(WEST.name);
  }
  const permissions = (slug: string): string => `/api/tenants/${slug}/permissions`;
  expect((await page.request.get(permissions(NORTH.slug))).status()).toBe(200);
  const foreign = await page.request.get(permissions(WEST.slug));
  expect(foreign.status()).toBe(404);
  // As for a tenant that does not exist.
  expect(await foreign.text()).toBe(
    await (await page.request.get(permissions('no-such-tenant'))).text(),
  );
  expect((await request.get(permissions(NORTH.slug))).status()).toBe(401);
});

for (const mode of ['light', 'dark'] as const) {
  test.describe(`in ${mode} mode`, () => {
    test.use({ colorScheme: mode });

    test('the frame and its pages pass axe and fit a phone, in every language', async ({
      page,
    }) => {
      // Forty-two views, each with axe.
      test.setTimeout(240_000);
      await signInAsAlice(page, '/app');
      await expect(page.getByTestId('tenant-list')).toBeVisible();
      const desktop = page.viewportSize() ?? PHONE;
      const tenant = `/t/${NORTH.slug}`;
      const team = ['members', 'roles', 'activity'].map((name) => `${tenant}/${name}`);
      const paths = ['/app', tenant, `${tenant}/projects`, ...team];
      for (const [word, language, next, nextCode] of [
        ['Language', 'en', 'Türkçe', 'tr'],
        ['Dil', 'tr', 'Deutsch', 'de'],
        ['Sprache', 'de', undefined, undefined],
      ] as const) {
        for (const path of [...paths, `/t/${NORTH.slug}/billing`]) {
          await page.setViewportSize(desktop);
          await page.goto(path);
          await expect(page.locator('html')).toHaveAttribute('lang', language);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          // North can buy a plan: the button comes with an answer of its own.
          if (path !== '/app') {
            await expect(sidebar(page).getByTestId('upgrade')).toBeVisible();
            await expect(sidebar(page).locator(`a[href="${tenant}/activity"]`)).toBeVisible();
          }
          if (team.includes(path)) {
            // The link of the page shown stands out by its background, and no other does.
            const links = sidebar(page).locator('[data-slot="sidebar-content"] a');
            const clear = 'rgba(0, 0, 0, 0)';
            await page.mouse.move(page.viewportSize()?.width ?? 0, 0);
            await expect(links.and(page.locator('[aria-current="page"]'))).toHaveAttribute(
              'href',
              path,
            );
            await expect(links.and(page.locator('[aria-current="page"]'))).not.toHaveCSS(
              'background-color',
              clear,
            );
            for (const link of await links.and(page.locator(':not([aria-current])')).all()) {
              await expect(link).toHaveCSS('background-color', clear);
            }
          }
          await expectAccessible(page, `${path} ${language}`);
          await page.setViewportSize(PHONE);
          await expectAccessible(page, `${path} ${language}, phone`);
        }
        if (next !== undefined) {
          await pickLanguage(page, word, next);
          await expect(page.locator('html')).toHaveAttribute('lang', nextCode);
        }
      }
      // The sheet, in the longest language.
      await languageButton(page, 'Sprache');
      await page.getByRole('button', { name: 'Menü' }).click();
      const sheet = page.getByRole('dialog', { name: 'Seitenleiste' });
      await expect(sheet.getByTestId('upgrade')).toBeVisible();
      await expectAccessible(page, 'sheet');
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      // The user's menu, on the same phone.
      await page.getByTestId('header-user').click();
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      await still(page);
      const box = await menu.boundingBox();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? PHONE.width + 1)).toBeLessThanOrEqual(PHONE.width);
      const results = await new AxeBuilder({ page })
        .include('[data-slot="dropdown-menu-content"]')
        .disableRules(['region'])
        .analyze();
      expect(results.violations.map((each) => `${each.id}: ${each.help}`)).toEqual([]);
    });
  });
}
