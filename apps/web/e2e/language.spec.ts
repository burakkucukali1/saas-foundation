import { expect, test, type Page } from '@playwright/test';
import { NORTH, password } from './support.ts';

// The language switcher as a viewer uses it (docs/adr/0040): they pick a language and that is all,
// with no second click. The choice changes the visible text on a public page and in the app area,
// lasts through a reload, and Keycloak's login page follows it. The earlier test clicked the
// "Change language" button after picking, and ran only on the configured localhost origin.

/** The header's language select, once React has attached its handlers. */
async function languageSelect(page: Page, label: string): Promise<ReturnType<Page['getByLabel']>> {
  const select = page.getByRole('banner').getByLabel(label);
  await expect(select).toHaveAttribute('data-ready', 'true');
  return select;
}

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

  // A public page: picking is enough.
  await (await languageSelect(page, 'Language')).selectOption('de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(banner.getByRole('link', { name: 'Anmelden' })).toBeVisible();
  await expect(page).toHaveURL(`${String(baseURL)}/`);
  await page.reload();
  await expect(banner.getByRole('link', { name: 'Anmelden' })).toBeVisible();

  // Keycloak's login page follows, and signing in keeps the language.
  await banner.getByRole('link', { name: 'Anmelden' }).click();
  await expect(page.locator('#kc-page-title')).toHaveText('Anmelden');
  await page.locator('#username').fill('alice');
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(`${String(baseURL)}/app`);
  await page.goto(`/t/${NORTH.slug}`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(banner.getByRole('button', { name: 'Abmelden' })).toBeVisible();
  await expect(page.getByLabel('Mandant', { exact: true })).toBeVisible();

  // The app area: back to English on the same page, and it lasts.
  await (await languageSelect(page, 'Sprache')).selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveURL(`${String(baseURL)}/t/${NORTH.slug}`);
  await expect(banner.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByLabel('Tenant', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(banner.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test.describe('from the keyboard', () => {
  // On macOS the arrow keys open a closed select's menu instead of moving its choice.
  test.skip(process.platform === 'darwin', 'arrow keys open the menu on macOS');

  test('the arrow keys move the choice without applying it, and Enter applies it', async ({
    page,
  }) => {
    await page.goto('/');
    const posts = recordLanguagePosts(page);
    const select = await languageSelect(page, 'Language');
    await select.focus();
    // Several changes: each would have sent the form if the arrow keys applied the choice.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowDown');
    await expect(select).toHaveValue('de');
    expect(posts).toEqual([]);
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    expect(posts).toHaveLength(1);
  });

  test('after the arrow keys, the button applies the choice', async ({ page }) => {
    await page.goto('/');
    const posts = recordLanguagePosts(page);
    const select = await languageSelect(page, 'Language');
    await select.focus();
    await page.keyboard.press('ArrowDown');
    await expect(select).toHaveValue('de');
    await page.getByRole('banner').getByRole('button', { name: 'Change language' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    expect(posts).toHaveLength(1);
  });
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
  await (await languageSelect(page, 'Language')).selectOption('de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page).toHaveURL(`${base.origin}/`);
});
