import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { NORTH, signInAsAlice } from './support.ts';

// The frame of every page (docs/adr/0025): header, collapsible sidebar, language switcher and the
// placeholder home page, through the real web app.

const project = process.env['PROJECT_NAME'] ?? '';
const sidebarCookie = `__Host-${project}-sidebar`;
const localeCookie = `__Host-${project}-locale`;

async function axeViolations(page: Page): Promise<string[]> {
  return (await new AxeBuilder({ page }).analyze()).violations.map(
    (violation) => `${violation.id}: ${violation.help}`,
  );
}

/** Whether the page is wider than the window: content that forces a sideways scroll. */
async function overflows(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
}

test('the home page has a header, a sidebar and placeholder cards, and passes axe', async ({
  page,
}) => {
  await page.goto('/');
  const banner = page.getByRole('banner');
  await expect(banner.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
    'href',
    '/auth/login?returnTo=/',
  );
  await expect(banner.getByLabel('Language')).toHaveValue('en');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  const cards = page.getByTestId('home-placeholders').getByRole('listitem');
  await expect(cards).toHaveCount(3);
  for (const card of await cards.all()) await expect(card).toContainText('Placeholder');
  expect(await axeViolations(page)).toEqual([]);

  // The first Tab reaches "Skip to content", which moves the focus past header and sidebar.
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#content')).toBeFocused();
});

test('the sidebar collapses and opens by mouse and keyboard, and the browser remembers it', async ({
  page,
  context,
  baseURL,
}) => {
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Menu' });
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(menu).toHaveAttribute('aria-controls', 'app-sidebar');
  await expect(nav).toBeVisible();

  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(nav).toBeHidden();
  const [cookie] = (await context.cookies(String(baseURL))).filter(
    (entry) => entry.name === sidebarCookie,
  );
  expect(cookie).toMatchObject({ value: 'collapsed', secure: true, sameSite: 'Lax', path: '/' });

  // A new page renders it collapsed at once.
  await page.reload();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(nav).toBeHidden();
  expect(await axeViolations(page)).toEqual([]);

  // By keyboard: the second Tab (after "Skip to content") reaches the menu button; Enter and
  // Space press it. While collapsed, no link of the sidebar takes the focus.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(menu).toBeFocused();
  for (let step = 0; step < 6; step += 1) {
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => document.activeElement?.closest('#app-sidebar') !== null),
    ).toBe(false);
  }
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(nav).toBeVisible();
  await page.keyboard.press('Space');
  await expect(nav).toBeHidden();
  await page.keyboard.press('Space');
  await expect(nav).toBeVisible();
  await page.reload();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
});

test.describe('without JavaScript', () => {
  // With JavaScript, picking is enough (language.spec.ts); the button is for browsers without it.
  test.use({ javaScriptEnabled: false });

  test('the switcher and its button change the language, and back', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.goto('/');
    const banner = page.getByRole('banner');
    await banner.getByLabel('Language').selectOption('de');
    await banner.getByRole('button', { name: 'Change language' }).click();
    await expect(page).toHaveURL(`${String(baseURL)}/`);
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(banner.getByRole('link', { name: 'Anmelden' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Hauptnavigation' })).toBeVisible();
    const [cookie] = (await context.cookies(String(baseURL))).filter(
      (entry) => entry.name === localeCookie,
    );
    expect(cookie).toMatchObject({ value: 'de', httpOnly: true, secure: true, sameSite: 'Lax' });

    // It wins over the browser's languages (English here), and stays on the next page.
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await banner.getByLabel('Sprache').selectOption('en');
    await banner.getByRole('button', { name: 'Sprache wechseln' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });
});

test('the language route refuses other sites and unknown languages, and returns only here', async ({
  page,
  baseURL,
}) => {
  await page.goto('/');
  const post = (origin: string, form: Record<string, string>) =>
    page.request.post('/preferences/locale', { headers: { origin }, form, maxRedirects: 0 });
  expect((await post('http://evil.example.test', { locale: 'de' })).status()).toBe(403);
  const anonymous = await page.request.post('/preferences/locale', {
    form: { locale: 'de' },
    maxRedirects: 0,
  });
  expect(anonymous.status()).toBe(403);
  const asJson = await page.request.post('/preferences/locale', {
    headers: { origin: String(baseURL), 'content-type': 'application/json' },
    data: { locale: 'de' },
    maxRedirects: 0,
  });
  expect(asJson.status()).toBe(403);
  expect((await post(String(baseURL), { locale: 'fr' })).status()).toBe(422);
  expect((await post(String(baseURL), { returnTo: '/' })).status()).toBe(422);
  const away = await post(String(baseURL), { locale: 'de', returnTo: '//evil.example.test/x' });
  expect(away.status()).toBe(303);
  expect(away.headers()['location']).toBe(`${String(baseURL)}/`);
  const back = await post(String(baseURL), { locale: 'en', returnTo: '/account' });
  expect(back.headers()['location']).toBe(`${String(baseURL)}/account`);
});

test("alice's sidebar leads to her tenant, its roles and its members, and she signs out in the header", async ({
  page,
  context,
  baseURL,
}) => {
  // No token reaches the browser through the frame: not in any page or RSC answer, not in a cookie
  // that script can read.
  const bodies: Promise<string>[] = [];
  page.on('response', (response) => {
    const type = response.headers()['content-type'] ?? '';
    if (/text\/html|text\/x-component|application\/json/.test(type)) {
      bodies.push(response.text().catch(() => ''));
    }
  });
  // The home page is public: a protected page starts the login.
  await signInAsAlice(page, '/account');
  await expect(page.getByTestId('username')).toHaveText('alice');
  await page.goto('/');
  await expect(page.getByTestId('header-user')).toContainText('alice');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('link', { name: 'Your account' })).toHaveAttribute('href', '/account');

  await nav.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByTestId('tenant-name')).toBeVisible();
  const shown = new URL(page.url()).pathname;
  await expect(nav.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
  await nav.getByRole('link', { name: 'Roles' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}${shown}#roles`);
  await expect(page.locator('#roles')).toBeInViewport();
  await nav.getByRole('link', { name: 'Members' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}${shown}#members`);
  await expect(page.locator('#members')).toBeInViewport();

  // On North's page, the sidebar is North's.
  await page.goto(`/t/${NORTH.slug}`);
  await expect(nav.getByRole('heading', { name: NORTH.name })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Roles' })).toHaveAttribute(
    'href',
    `/t/${NORTH.slug}#roles`,
  );

  expect(await page.evaluate(() => document.cookie)).not.toContain(`__Host-${project}-session`);
  for (const body of await Promise.all(bodies)) {
    expect(body).not.toMatch(/eyJ[\w-]+\.eyJ[\w-]+\./);
    expect(body).not.toMatch(/access_token|refresh_token|id_token/);
  }

  // The viewer's choices outlive the session: collapsed before signing out, collapsed after.
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(nav).toBeHidden();
  await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}/`);
  await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Menu' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  expect(
    (await context.cookies(String(baseURL))).find((entry) => entry.name === sidebarCookie)?.value,
  ).toBe('collapsed');
});

test('the pages fit a phone, with the sidebar open or collapsed', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  for (const path of ['/', `/t/${NORTH.slug}`, '/account']) {
    await page.goto(path);
    expect(await overflows(page), path).toBe(false);
  }
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeHidden();
  await page.goto(`/t/${NORTH.slug}`);
  expect(await overflows(page)).toBe(false);
  expect(await axeViolations(page)).toEqual([]);
});
