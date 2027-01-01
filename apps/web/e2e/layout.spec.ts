import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readTokens } from '@workspace/design-tokens';
import { languageButton, NORTH, sidebar, signInAsAlice, SOUTH } from './support.ts';

// The frames of the pages (docs/adr/0025, 0042), through the real web app: the public pages' header
// with no sidebar, the landing page, and the signed-in app's frame without JavaScript. The sidebar
// and the header's menus with it are in shell.spec.ts.

const project = process.env['PROJECT_NAME'] ?? '';
const sidebarCookie = `__Host-${project}-sidebar`;
const localeCookie = `__Host-${project}-locale`;
const tokens = readTokens();

/** `#1d4ed8` as the browser reports a computed colour: `rgb(29, 78, 216)`. */
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
}

async function axeViolations(page: Page): Promise<string[]> {
  return (await new AxeBuilder({ page }).analyze()).violations.map(
    (violation) => `${violation.id}: ${violation.help}`,
  );
}

/** Whether the page is wider than the window: content that forces a sideways scroll. */
async function overflows(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
}

test('the landing page has a header without a sidebar, its sections and a footer, and passes axe', async ({
  page,
  baseURL,
}) => {
  await page.goto('/');
  const banner = page.getByRole('banner');
  await expect(banner.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
    'href',
    '/auth/login?returnTo=/app',
  );
  await expect(banner.getByRole('button', { name: 'Language: English' })).toBeVisible();
  // No sidebar and no menu button: those are the signed-in app's.
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Menu' })).toHaveCount(0);

  // The hero: a heading, the call to action and signing in.
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const hero = page.locator('section', { has: page.getByRole('heading', { level: 1 }) });
  for (const name of ['Get started', 'Sign in']) {
    await expect(hero.getByRole('link', { name })).toHaveAttribute(
      'href',
      '/auth/login?returnTo=/app',
    );
  }
  await expect(page.getByTestId('landing-features').locator(':scope > li')).toHaveCount(6);
  // Three tiers, each with its own list of three points.
  const tiers = page.getByTestId('landing-pricing').locator(':scope > li');
  await expect(tiers).toHaveCount(3);
  for (const tier of await tiers.all()) {
    await expect(tier.getByRole('heading', { level: 3 })).toBeVisible();
    await expect(tier.getByRole('listitem')).toHaveCount(3);
    await expect(tier.getByRole('link', { name: 'Get started' })).toHaveAttribute(
      'href',
      '/auth/login?returnTo=/app',
    );
  }
  await expect(page.getByRole('contentinfo')).toContainText('SaaS Foundation: placeholder text');
  // Within the page: Next.js's route announcer is an alert of its own.
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);

  // The header's links lead to the sections.
  const sections = banner.getByRole('navigation', { name: 'Sections' });
  await sections.getByRole('link', { name: 'Pricing' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}/#pricing`);
  await expect(page.locator('#pricing')).toBeInViewport();
  await sections.getByRole('link', { name: 'Features' }).click();
  await expect(page.locator('#features')).toBeInViewport();

  // The first Tab reaches "Skip to content", which moves the focus past the header.
  await page.goto('/');
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#content')).toBeFocused();
});

test('a page that does not exist is public: the public header, and the way back home', async ({
  page,
  baseURL,
}) => {
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId('not-found')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to the start page' })).toHaveAttribute(
    'href',
    '/',
  );
  await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
  await expect(page.getByRole('contentinfo')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // The header's section links lead to the landing page's sections from any public page.
  await page
    .getByRole('banner')
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('link', { name: 'Pricing' })
    .click();
  await expect(page).toHaveURL(`${String(baseURL)}/#pricing`);
  await expect(page.locator('#pricing')).toBeInViewport();
});

test('a signed-in viewer on a page that does not exist gets the way into the app', async ({
  page,
}) => {
  await signInAsAlice(page, '/app');
  await expect(page.getByTestId('tenant-list')).toBeVisible();
  expect((await page.goto('/no-such-page'))?.status()).toBe(404);
  const banner = page.getByRole('banner');
  await expect(banner.getByRole('link', { name: 'Open the app' })).toHaveAttribute('href', '/app');
  await expect(banner.getByRole('link', { name: 'Sign in' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
});

test('a failed sign-in is said on the landing page, and only then', async ({ page }) => {
  await page.goto('/?login=failed');
  const alert = page.getByRole('main').getByRole('alert');
  await expect(alert).toHaveText('Sign-in failed. Please try again.');
  await page.goto('/');
  await expect(alert).toHaveCount(0);
});

test('the landing page is in Turkish for a Turkish browser, and fits a phone there', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'tr-TR' });
  const page = await context.newPage();
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Ekibinizin işini tek yerden yürütün',
  );
  for (const path of ['/', '/no-such-page']) {
    await page.goto(path);
    expect(await overflows(page), path).toBe(false);
    expect(await axeViolations(page), path).toEqual([]);
  }
  await context.close();
});

test('the landing page is in German for a German browser, and fits a phone there', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'de-DE' });
  const page = await context.newPage();
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Die Arbeit Ihres Teams an einem Ort',
  );
  const hero = page.locator('section', { has: page.getByRole('heading', { level: 1 }) });
  await expect(hero.getByRole('link', { name: 'Jetzt starten' })).toBeVisible();
  const sections = page.getByRole('banner').getByRole('navigation', { name: 'Bereiche' });
  await expect(sections.getByRole('link', { name: 'Funktionen' })).toBeVisible();
  await expect(sections.getByRole('link', { name: 'Preise' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Preise' })).toBeVisible();
  for (const path of ['/', '/no-such-page']) {
    await page.goto(path);
    expect(await overflows(page), path).toBe(false);
    expect(await axeViolations(page), path).toEqual([]);
  }
  await context.close();
});

test("the app's home asks for a sign-in, and a signed-in viewer goes from / to it", async ({
  page,
  baseURL,
}) => {
  // The proxy sends a browser without a session to the login before the page renders.
  const early = await page.request.get('/app', { maxRedirects: 0 });
  expect(early.status()).toBe(303);
  expect(early.headers()['location']).toMatch(/\/auth\/login\?returnTo=%2Fapp$/);
  expect(early.headers()['cache-control']).toBe('no-store');
  await page.goto('/app');
  await expect(page.locator('#kc-form-login')).toBeVisible();
  await signInAsAlice(page, '/app');
  await expect(page).toHaveURL(`${String(baseURL)}/app`);
  await expect(page.getByTestId('tenant-list')).toContainText(NORTH.name);
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  const cards = page.getByTestId('home-placeholders').getByRole('listitem');
  await expect(cards).toHaveCount(3);
  for (const card of await cards.all()) await expect(card).toContainText('Placeholder');
  expect(await axeViolations(page)).toEqual([]);

  // "/" is the landing page for visitors only.
  await page.goto('/');
  await expect(page).toHaveURL(`${String(baseURL)}/app`);
});

test.describe('without JavaScript', () => {
  // With JavaScript, the menu is enough (language.spec.ts); without it, the menu cannot open, and the
  // same form with a select and a button, in <noscript>, changes the language (docs/adr/0044).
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
    await expect(banner.getByRole('navigation', { name: 'Bereiche' })).toBeVisible();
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

  // A button that needs a script is not shown (docs/adr/0046): the theme and language menus and the
  // sidebar's toggle. The sidebar stays open, even when this browser had collapsed it.
  test('the app area shows no control that needs JavaScript, and its sidebar stays open', async ({
    page,
    context,
    baseURL,
  }) => {
    const { hostname } = new URL(String(baseURL));
    await context.addCookies([
      { name: sidebarCookie, value: 'collapsed', domain: hostname, path: '/', secure: true },
    ]);
    await signInAsAlice(page, `/t/${NORTH.slug}`);
    await expect(page).toHaveURL(`${String(baseURL)}/t/${NORTH.slug}`);
    const banner = page.getByRole('banner');
    for (const name of ['Menu', 'Theme', 'Language:']) {
      const button = banner.getByRole('button', { name, includeHidden: true });
      // The sidebar has a button for wide windows and one for phones.
      await expect(button, name).toHaveCount(name === 'Menu' ? 2 : 1);
      await expect(button.first(), name).toBeHidden();
      await expect(button.last(), name).toBeHidden();
    }
    await expect(page.getByTestId('header-user')).toBeHidden();
    // A slow Keycloak leaves the username (docs/adr/0051): ask again.
    await expect(async () => {
      await page.reload();
      await expect(banner).toContainText('alice@example.test', { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await expect(nav).toBeVisible();
    await expect(banner.getByLabel('Language')).toBeVisible();
    await expect(banner.getByRole('button', { name: 'Change language' })).toBeVisible();
    await expect(sidebar(page).getByRole('button', { name: 'Sign out' })).toBeVisible();
    // Open, not a rail of icons: its links have their text.
    await expect(nav.getByText('Projects')).toBeInViewport();
    expect((await nav.getByText('Projects').boundingBox())?.width ?? 0).toBeGreaterThan(20);
    // The page says that its forms need JavaScript. (Playwright's text matching skips <noscript>
    // content, so the notice is found by its role there.)
    const notice = page.locator('noscript [role="status"]');
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText(
      'Without JavaScript you can read these pages, move between them, change the language and sign out. The forms on the pages need JavaScript.',
    );

    // The link to the activity needs a permission, which comes with the page (docs/adr/0064).
    // After a slow answer of the access service it is missing: ask again.
    const activity = nav.getByRole('link', { name: 'Activity' });
    await expect(async () => {
      await page.reload();
      await expect(activity).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });

    // The tenant switcher's select needs a script; its tenants are links instead.
    const select = page.getByRole('combobox', { name: 'Switch workspace', includeHidden: true });
    await expect(select).toHaveCount(1);
    await expect(select).toBeHidden();
    const tenants = page.getByRole('navigation', { name: 'Workspace' });
    await expect(tenants.getByRole('link', { name: NORTH.name })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await tenants.getByRole('link', { name: SOUTH.name }).click();
    await expect(page).toHaveURL(`${String(baseURL)}/t/${SOUTH.slug}`);
    await expect(page.getByTestId('tenant-name')).toHaveText(SOUTH.name);
    await expect(async () => {
      await page.reload();
      await expect(activity).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await activity.click();
    await expect(page).toHaveURL(`${String(baseURL)}/t/${SOUTH.slug}/activity`);
    await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible();

    // The same on a phone, and in the device's dark mode: the frame's colours follow it.
    await page.setViewportSize({ width: 375, height: 800 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(nav).toBeVisible();
    await expect(banner.getByRole('button', { name: 'Menu' })).toHaveCount(0);
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      rgb(tokens.colorDark.background),
    );
    await expect(sidebar(page)).toHaveCSS('background-color', rgb(tokens.colorDark.card));
    await expect(banner).toHaveCSS('background-color', rgb(tokens.colorDark.card));
    // Also narrower, and with fonts as wide as Linux's: each system has its own.
    await page.evaluate(() => {
      for (const element of document.querySelectorAll<HTMLElement>('body, body *')) {
        const mono = getComputedStyle(element).fontFamily.includes('mono');
        element.style.fontFamily = mono ? 'Courier New, monospace' : 'Verdana, DejaVu Sans';
      }
    });
    for (const width of [375, 320]) {
      await page.setViewportSize({ width, height: 800 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        String(width),
      ).toBeLessThan(1);
    }
  });

  test("the language form switches on a tenant page in the app's frame, and back", async ({
    page,
    baseURL,
  }) => {
    const tenantPage = `${String(baseURL)}/t/${NORTH.slug}`;
    await signInAsAlice(page, `/t/${NORTH.slug}`);
    await expect(page).toHaveURL(tenantPage);
    const banner = page.getByRole('banner');
    await banner.getByLabel('Language').selectOption('de');
    await banner.getByRole('button', { name: 'Change language' }).click();
    await expect(page).toHaveURL(tenantPage);
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page.getByRole('navigation', { name: 'Hauptnavigation' })).toBeVisible();
    await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
    await banner.getByLabel('Sprache').selectOption('en');
    await banner.getByRole('button', { name: 'Sprache wechseln' }).click();
    await expect(page).toHaveURL(tenantPage);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  });

  test('the switcher keeps the page and its query string: an invitation link keeps its token', async ({
    page,
    baseURL,
  }) => {
    // Without a session the invitation page sends the viewer to login and back (docs/adr/0035),
    // which needs no JavaScript either.
    const link = '/invitations/accept?token=fictional-invitation-token_123';
    await signInAsAlice(page, link);
    await expect(page).toHaveURL(`${String(baseURL)}${link}`);
    const banner = page.getByRole('banner');
    await banner.getByLabel('Language').selectOption('de');
    await banner.getByRole('button', { name: 'Change language' }).click();
    await expect(page).toHaveURL(`${String(baseURL)}${link}`);
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page.getByRole('heading', { name: 'Einladung annehmen' })).toBeVisible();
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
  // Anything but a same-origin relative path returns home (docs/adr/0045).
  for (const returnTo of [
    '//evil.example.test/x',
    'https://evil.example.test/x',
    'javascript:alert(1)',
    '/\\evil.example.test',
    '/\t/evil.example.test',
    '/.//evil.example.test',
    '/a/..//evil.example.test',
  ]) {
    const away = await post(String(baseURL), { locale: 'de', returnTo });
    expect(away.status(), returnTo).toBe(303);
    expect(away.headers()['location'], returnTo).toBe(`${String(baseURL)}/`);
  }
  // A header cannot be smuggled in: raw line breaks return home, encoded ones stay encoded.
  const split = await post(String(baseURL), { locale: 'en', returnTo: '/\r\nSet-Cookie: a=b' });
  expect(split.status()).toBe(303);
  expect(split.headers()['location']).toBe(`${String(baseURL)}/`);
  expect(split.headersArray().filter((header) => header.value.includes('a=b'))).toEqual([]);
  // A way back that is too long still switches the language, and returns home.
  const long = await post(String(baseURL), { locale: 'en', returnTo: `/${'a'.repeat(2048)}` });
  expect(long.status()).toBe(303);
  expect(long.headers()['location']).toBe(`${String(baseURL)}/`);
  const encoded = await post(String(baseURL), {
    locale: 'en',
    returnTo: '/x?next=%0d%0aSet-Cookie:%20a=b',
  });
  expect(encoded.headers()['location']).toBe(`${String(baseURL)}/x?next=%0d%0aSet-Cookie:%20a=b`);
  const carriers = encoded
    .headersArray()
    .filter((header) => header.value.includes('a=b'))
    .map((header) => header.name.toLowerCase());
  expect(carriers).toEqual(['location']);
  const back = await post(String(baseURL), {
    locale: 'en',
    returnTo: '/invitations/accept?token=fictional-token#top',
  });
  expect(back.headers()['location']).toBe(
    `${String(baseURL)}/invitations/accept?token=fictional-token#top`,
  );
});

test("alice's sidebar leads to her tenant, its roles and its members, and she signs out there", async ({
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
  // The landing page is public: a protected page starts the login.
  await signInAsAlice(page, '/account');
  await expect(page.getByTestId('username')).toHaveText('alice');
  await page.goto('/app');
  await expect(page.getByTestId('header-user')).toContainText('alice');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });

  await nav.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByTestId('tenant-name')).toBeVisible();
  const shown = new URL(page.url()).pathname;
  await expect(nav.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
  await nav.getByRole('link', { name: 'Roles' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}${shown}/roles`);
  await expect(page.getByRole('heading', { level: 1, name: 'Roles' })).toBeVisible();
  await nav.getByRole('link', { name: 'Members' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}${shown}/members`);
  await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();

  // On North's page, the sidebar is North's.
  await page.goto(`/t/${NORTH.slug}`);
  await expect(sidebar(page).getByTestId('workspace-name')).toHaveText(NORTH.name);
  await expect(nav.getByRole('link', { name: 'Roles' })).toHaveAttribute(
    'href',
    `/t/${NORTH.slug}/roles`,
  );

  expect(await page.evaluate(() => document.cookie)).not.toContain(`__Host-${project}-session`);
  for (const body of await Promise.all(bodies)) {
    expect(body).not.toMatch(/eyJ[\w-]+\.eyJ[\w-]+\./);
    expect(body).not.toMatch(/access_token|refresh_token|id_token/);
  }

  // The viewer's choices outlive the session: collapsed before signing out, collapsed after. Signing
  // out ends on the landing page, which has no sidebar.
  await languageButton(page, 'Language');
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.getByRole('button', { name: 'Menu' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await sidebar(page).getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}/`);
  await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Menu' })).toHaveCount(0);
  expect(
    (await context.cookies(String(baseURL))).find((entry) => entry.name === sidebarCookie)?.value,
  ).toBe('collapsed');
});

test('the public pages fit a phone and pass axe there', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  for (const path of ['/', '/no-such-page']) {
    await page.goto(path);
    expect(await overflows(page), path).toBe(false);
    expect(await axeViolations(page), path).toEqual([]);
  }
});
