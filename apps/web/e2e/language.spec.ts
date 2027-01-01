import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  languageButton,
  NORTH,
  password,
  pickLanguage,
  sidebar,
  signInAsAlice,
} from './support.ts';

// The language switcher as a viewer uses it (docs/adr/0040, 0044): a menu in the header with the
// current language's flag and code; they pick a language and that is all. The choice changes the visible
// text on a public page and in the app area, lasts through a reload, and Keycloak's login page
// follows it. From the keyboard the menu opens, moves and closes without sending anything, and
// Enter applies the language.

/** Records every POST /preferences/locale the page sends. */
function recordLanguagePosts(page: Page): string[] {
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/preferences/locale') {
      posts.push(request.url());
    }
  });
  return posts;
}

test('picking a language changes the text of a public page, the login page and the app area', async ({
  page,
  baseURL,
}) => {
  expect(password, 'E2E_USER_PASSWORD (run with pnpm web:e2e)').not.toBe('');
  await page.goto('/');
  const banner = page.getByRole('banner');
  await expect(banner.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(await languageButton(page, 'Language')).toHaveAccessibleName('Language: English en');

  // A public page: picking is enough.
  await pickLanguage(page, 'Language', 'Deutsch');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(banner.getByRole('link', { name: 'Anmelden' })).toBeVisible();
  await expect(await languageButton(page, 'Sprache')).toHaveAccessibleName('Sprache: Deutsch de');
  await expect((await languageButton(page, 'Sprache')).locator('[lang]')).toHaveAttribute(
    'lang',
    'de',
  );
  await expect(page).toHaveURL(`${String(baseURL)}/`);
  await page.reload();
  await expect(banner.getByRole('link', { name: 'Anmelden' })).toBeVisible();
  // On the German page, each language still has its own name.
  await (await languageButton(page, 'Sprache')).click();
  await expect(
    page.getByRole('menu', { name: 'Sprache: Deutsch' }).getByRole('menuitemradio'),
  ).toHaveText([/^English/, /^Deutsch/, /^Türkçe/]);
  await page.keyboard.press('Escape');

  // Keycloak's login page follows, and signing in keeps the language.
  await banner.getByRole('link', { name: 'Anmelden' }).click();
  await expect(page.locator('#kc-page-title')).toHaveText('Anmelden');
  await page.locator('#username').fill('alice');
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(`${String(baseURL)}/app`);
  await page.goto(`/t/${NORTH.slug}`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(sidebar(page).getByRole('button', { name: 'Abmelden' })).toBeVisible();
  await expect(page.getByLabel('Arbeitsbereich wechseln')).toBeVisible();

  // The app area: back to English on the same page, and it lasts.
  await pickLanguage(page, 'Sprache', 'English');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveURL(`${String(baseURL)}/t/${NORTH.slug}`);
  await expect(sidebar(page).getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByLabel('Switch workspace')).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(sidebar(page).getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test('Turkish reaches the public page, the login page, the app area and its dates', async ({
  page,
  baseURL,
}) => {
  await page.goto('/');
  await pickLanguage(page, 'Language', 'Türkçe');
  await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
  const button = await languageButton(page, 'Dil');
  await expect(button).toHaveAccessibleName('Dil: Türkçe tr');
  // Turkish writes the euro before the amount, German after it.
  await expect(page.getByTestId('landing-pricing')).toContainText('€29');
  // The capital letters are made by the stylesheet.
  await expect(button).toContainText('TR', { useInnerText: true });
  await expect(button.locator('img')).toHaveAttribute('src', '/flags/tr.svg');

  await page.getByRole('banner').getByRole('link', { name: 'Oturum aç' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
  await expect(page.locator('#kc-page-title')).toHaveText('Oturum aç');
  // Keycloak's own texts are Turkish too, a wrong password's included.
  await expect(page.locator('label[for="password"]')).toHaveText('Şifre');
  await page.locator('#username').fill('alice');
  await page.locator('#password').fill('fictional-wrong-password');
  await page.locator('#kc-login').click();
  await expect(page.getByText('Geçersiz kullanıcı adı veya şifre.')).toBeVisible();
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(`${String(baseURL)}/app`);
  await expect(page.getByRole('heading', { level: 1, name: 'Hoş geldiniz' })).toBeVisible();

  await page.goto(`/t/${NORTH.slug}`);
  await expect(sidebar(page).getByRole('button', { name: 'Oturumu kapat' })).toBeVisible();
  await expect(page.getByLabel('Çalışma alanını değiştir')).toBeVisible();
  await page.goto(`/t/${NORTH.slug}/settings/members`);
  const months = /\d{1,2} (Oca|Şub|Mar|Nis|May|Haz|Tem|Ağu|Eyl|Eki|Kas|Ara) \d{4}/;
  await expect(page.getByText(/^Katılma tarihi: /).first()).toHaveText(months);
});

test('the menu tells screen readers the languages, each in itself, and which one is on; the flags are pictures only', async ({
  page,
}) => {
  await page.goto('/');
  const button = await languageButton(page, 'Language');
  await expect(button).toHaveAttribute('aria-haspopup', 'menu');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await button.click();
  const menu = page.getByRole('menu', { name: 'Language: English' });
  await expect(menu).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  const items = menu.getByRole('menuitemradio');
  for (const [index, name] of ['English', 'Deutsch', 'Türkçe'].entries()) {
    await expect(items.nth(index)).toHaveAccessibleName(name);
  }
  await expect(menu.getByRole('menuitemradio', { name: 'English' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(menu.getByRole('menuitemradio', { name: 'Deutsch' })).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await expect(menu.getByRole('menuitemradio', { name: 'English' })).toHaveAttribute('lang', 'en');
  await expect(menu.getByRole('menuitemradio', { name: 'Deutsch' })).toHaveAttribute('lang', 'de');
  await expect(button.locator('[lang]')).toHaveAttribute('lang', 'en');
  // The flag of the language that is on and its code; the menu has a flag for each. A picture without
  // a text of its own is nothing to screen readers: the names say the language (docs/adr/0051).
  await expect(button).toContainText('EN', { useInnerText: true });
  await expect(button.locator('img')).toHaveAttribute('src', '/flags/gb.svg');
  await expect(items.locator('img')).toHaveCount(3);
  await expect(items.nth(1).locator('img')).toHaveAttribute('src', '/flags/de.svg');
  await expect(items.nth(2).locator('img')).toHaveAttribute('src', '/flags/tr.svg');
  for (const flag of await page.locator('img[src^="/flags/"]').all()) {
    await expect(flag).toHaveAttribute('alt', '');
    // Loaded, and allowed by the Content-Security-Policy.
    await expect
      .poll(() => flag.evaluate((img) => img instanceof HTMLImageElement && img.naturalWidth > 0))
      .toBe(true);
  }
  // With JavaScript, the <noscript> form is not there: one control, not two.
  const banner = page.getByRole('banner');
  await expect(banner.getByRole('combobox')).toHaveCount(0);
  await expect(banner.getByRole('button', { name: 'Change language' })).toHaveCount(0);
  // axe on the open menu. Radix renders it into a portal outside the landmarks, as a popup of its
  // button, so `region` does not apply to it.
  await menu.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
  });
  const results = await new AxeBuilder({ page })
    .include('[data-slot="dropdown-menu-content"]')
    .disableRules(['region'])
    .analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
});

test('from the keyboard, the menu opens, moves and closes without applying, and Enter applies', async ({
  page,
  baseURL,
}) => {
  await page.goto('/');
  const posts = recordLanguagePosts(page);
  const button = await languageButton(page, 'Language');
  await button.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Language: English' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitemradio', { name: 'English' })).toBeFocused();
  // Several moves: each would have sent the form if moving applied the choice.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitemradio', { name: 'Deutsch' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();
  // Nothing was sent: no form post settles later, and the page has not moved.
  await page.waitForLoadState('networkidle');
  expect(posts).toEqual([]);
  await expect(page).toHaveURL(`${String(baseURL)}/`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  // Space opens it too; Enter on a language applies it.
  await page.keyboard.press('Space');
  await expect(menu).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitemradio', { name: 'Deutsch' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  expect(posts).toHaveLength(1);
});

test('switching keeps the query string: an invitation link keeps its token', async ({
  page,
  baseURL,
}) => {
  // A public page with a query, then the page an invitation's link opens (docs/adr/0045).
  await page.goto('/?from=mail&note=a%20b');
  await pickLanguage(page, 'Language', 'Deutsch');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page).toHaveURL(`${String(baseURL)}/?from=mail&note=a+b`);
  await pickLanguage(page, 'Sprache', 'English');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveURL(`${String(baseURL)}/?from=mail&note=a+b`);

  const link = '/invitations/accept?token=fictional-invitation-token_123';
  await signInAsAlice(page, link);
  await expect(page).toHaveURL(`${String(baseURL)}${link}`);
  await expect(page.getByRole('heading', { name: 'Accept the invitation' })).toBeVisible();
  // The page's referrer policy lets its forms send our Origin (docs/adr/0045).
  const switched = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && new URL(request.url()).pathname === '/preferences/locale',
  );
  await pickLanguage(page, 'Language', 'Deutsch');
  const headers = await (await switched).allHeaders();
  expect(headers['origin']).toBe(new URL(String(baseURL)).origin);
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page).toHaveURL(`${String(baseURL)}${link}`);
  await expect(page.getByRole('heading', { name: 'Einladung annehmen' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Einladung annehmen' })).toBeVisible();
});

test('picking the current language sends nothing', async ({ page }) => {
  await page.goto('/');
  const posts = recordLanguagePosts(page);
  await pickLanguage(page, 'Language', 'English');
  await expect(page.getByRole('menu')).toBeHidden();
  expect(posts).toEqual([]);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('opened on 127.0.0.1, the app moves to its localhost origin, where switching works', async ({
  page,
  baseURL,
}) => {
  const base = new URL(String(baseURL));
  test.skip(base.hostname !== 'localhost', 'only for a localhost base URL');
  const redirect = await page.request.get(`http://127.0.0.1:${base.port}/t/x?from=loopback`, {
    maxRedirects: 0,
  });
  expect(redirect.status()).toBe(307);
  expect(redirect.headers()['location']).toBe(`${base.origin}/t/x?from=loopback`);
  await page.goto(`http://127.0.0.1:${base.port}/`);
  await expect(page).toHaveURL(`${base.origin}/`);
  await pickLanguage(page, 'Language', 'Deutsch');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page).toHaveURL(`${base.origin}/`);
});
