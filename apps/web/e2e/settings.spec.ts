import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readMailpit } from '@workspace/testing';
import {
  NORTH,
  password,
  pickLanguage,
  signInAs,
  signInAsAlice,
  SIGNUP_USER,
  toast,
  WEST,
} from './support.ts';

// The settings area (docs/adr/0050) through the whole stack: the profile is Keycloak's, read and
// changed through its Account API; the password email is asked for at the notification service, sent
// by Keycloak, and caught by Mailpit. Ending a subscription in the danger zone is in billing.spec.ts,
// with the subscription it needs.

const MAILPIT = process.env['E2E_MAILPIT_URL'] ?? '';
const SETTINGS = `/t/${NORTH.slug}/settings`;

/** The settings pages of a tenant and of the account, with their headings. */
const PAGES = [
  [`${SETTINGS}/general`, 'General'],
  [`${SETTINGS}/profile`, 'Profile'],
  [`${SETTINGS}/security`, 'Security'],
  [`${SETTINGS}/danger-zone`, 'Danger zone'],
  ['/account/general', 'General'],
  ['/account', 'Profile'],
  ['/account/security', 'Security'],
  ['/account/danger-zone', 'Danger zone'],
] as const;

function settingsNav(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Settings' });
}

async function axeViolations(page: Page): Promise<string[]> {
  return (await new AxeBuilder({ page }).analyze()).violations.map(
    (violation) => `${violation.id}: ${violation.help}`,
  );
}

async function overflows(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
}

test('the settings have their own navigation, a way back, and mark the page shown', async ({
  page,
  baseURL,
}) => {
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  const main = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(page.getByRole('banner').getByRole('link', { name: 'Back' })).toHaveCount(0);
  await main.getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}${SETTINGS}/general`);
  await expect(main.getByRole('link', { name: 'Settings' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByTestId('settings-tenant-name')).toHaveText(NORTH.name);

  const nav = settingsNav(page);
  for (const name of ['Profile', 'Security', 'Danger zone', 'General']) {
    const link = nav.getByRole('link', { name });
    // From the keyboard; the focus stays on the link, as the navigation stays on the page.
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(link).toBeFocused();
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  }

  await page.getByRole('banner').getByRole('link', { name: 'Back' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}/t/${NORTH.slug}`);
  await page.goto('/account/security');
  await page.getByRole('banner').getByRole('link', { name: 'Back' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}/app`);

  // Another tenant's settings are not found, and nothing of the settings is around that.
  expect((await page.goto(`/t/${WEST.slug}/settings/general`))?.status()).toBe(404);
  await expect(page.getByTestId('not-found')).toBeVisible();
  await expect(settingsNav(page)).toHaveCount(0);
});

test('bob changes his name, which Keycloak keeps, and nothing else', async ({ page }) => {
  await signInAs(page, 'bob', '/account');
  const form = page.getByTestId('profile-form');
  const name = form.getByLabel('Full name');
  const save = form.getByRole('button', { name: 'Save changes' });
  await expect(form.getByLabel('Email address')).toHaveValue('bob@example.test');
  await expect(form.getByLabel('Email address')).toHaveAttribute('readonly', '');
  await expect(form.getByLabel('Email address')).toHaveAccessibleDescription(
    /cannot be changed here/,
  );
  const before = await name.inputValue();
  await expect(save).toBeDisabled();

  // Spaces around the name are no change; an empty or odd name cannot be saved.
  await name.fill(`  ${before} `);
  await expect(save).toBeDisabled();
  await name.fill('');
  await expect(form.getByRole('alert')).toHaveText('Enter your name.');
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(save).toBeDisabled();
  await name.fill('<Bob>');
  await expect(form.getByRole('alert')).toContainText('no special characters');
  await expect(save).toBeDisabled();

  try {
    await name.fill('Bob Maria Müller-Example');
    await expect(form.getByRole('alert')).toHaveCount(0);
    await name.press('Enter');
    await expect(toast(page, 'success')).toHaveText('Your profile is saved.');
    await expect(save).toBeDisabled();
    await page.reload();
    await expect(name).toHaveValue('Bob Maria Müller-Example');
    await expect(form.getByLabel('Email address')).toHaveValue('bob@example.test');
  } finally {
    await name.fill(before);
    await save.click();
    await expect(toast(page, 'success').first()).toBeVisible();
    await page.reload();
    await expect(name).toHaveValue(before);
  }
});

test('a user has the password email sent to themselves, in their language, and its link sets a new one', async ({
  page,
  browser,
}) => {
  expect(MAILPIT, 'E2E_MAILPIT_URL (run with pnpm web:e2e)').not.toBe('');
  expect(SIGNUP_USER, 'E2E_SIGNUP_USER (run with pnpm web:e2e)').not.toBe('');
  // The run's own user: nobody else needs their password, and their daily limit starts at none.
  const address = `${SIGNUP_USER}@example.test`;
  const links = async (): Promise<string[]> =>
    (await readMailpit(MAILPIT))
      .filter((mail) => mail.to.includes(address) && mail.text.includes('/login-actions/'))
      .map((mail) => /https?:\/\/\S+\/login-actions\/\S+/.exec(mail.text)?.[0] ?? '');
  await signInAs(page, SIGNUP_USER, '/account/security');
  await pickLanguage(page, 'Language', 'Deutsch');
  await expect(page.getByRole('heading', { level: 1, name: 'Sicherheit' })).toBeVisible();
  await expect(page.getByText(`Die E-Mail geht an ${address}.`)).toBeVisible();
  const send = page.getByRole('button', { name: 'E-Mail zum Zurücksetzen senden' });
  await send.click();
  await expect(toast(page, 'success')).toHaveText(`Die E-Mail an ${address} ist unterwegs.`);
  await expect.poll(async () => (await links()).length).toBe(1);

  // The service, not the button, keeps a second one back.
  await expect(send).toBeEnabled();
  await send.click();
  await expect(toast(page, 'error')).toContainText('Warten Sie eine Minute');
  expect(await links()).toHaveLength(1);

  // The link works in any browser, and the new password signs in.
  const context = await browser.newContext();
  const other = await context.newPage();
  await other.goto((await links())[0] ?? '');
  await expect(other.locator('html')).toHaveAttribute('lang', 'de');
  await other.locator('#kc-info-message a').click();
  const next = `${password}-new`;
  await other.locator('#password-new').fill(next);
  await other.locator('#password-confirm').fill(next);
  await other.locator('#kc-passwd-update-form [type="submit"]').first().click();
  await expect(other.locator('#password-new')).toHaveCount(0);
  await context.clearCookies();
  await other.goto('/account');
  await other.locator('#username').fill(SIGNUP_USER);
  await other.locator('#password').fill(next);
  await other.locator('#kc-login').click();
  await expect(other.getByTestId('username')).toHaveText(SIGNUP_USER);
  await context.close();
});

test('the danger zone says so when there is nothing to end', async ({ page }) => {
  // North never subscribed: nothing to end.
  await signInAsAlice(page, `${SETTINGS}/danger-zone`);
  await expect(page.getByTestId('danger-zone-empty')).toContainText('has no subscription');
  await page.goto('/account/danger-zone');
  await expect(page.getByTestId('danger-zone-empty')).toBeVisible();
  await expect(page.getByRole('button', { name: 'End subscription' })).toHaveCount(0);
});

test('the general page changes the language and the theme of this browser', async ({ page }) => {
  await signInAsAlice(page, '/account/general');
  const content = page.getByRole('main');
  await content.getByLabel('Theme').selectOption('dark');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.reload();
  await expect(content.getByLabel('Theme')).toHaveValue('dark');
  await content.getByLabel('Language').selectOption('de');
  await content.getByRole('button', { name: 'Change language' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Allgemein' })).toBeVisible();
  await expect(page).toHaveURL(/\/account\/general$/);
});

for (const mode of ['light', 'dark'] as const) {
  test.describe(`in ${mode} mode`, () => {
    test.use({ colorScheme: mode });

    test('every settings page passes axe, and fits a phone in both languages', async ({ page }) => {
      await signInAsAlice(page, `${SETTINGS}/general`);
      await expect(page.getByTestId('settings-tenant-name')).toBeVisible();
      for (const [path, heading] of PAGES) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
        expect(await axeViolations(page), path).toEqual([]);
      }
      await page.setViewportSize({ width: 360, height: 740 });
      await pickLanguage(page, 'Language', 'Deutsch');
      await expect(page.locator('html')).toHaveAttribute('lang', 'de');
      for (const [path] of PAGES) {
        await page.goto(path);
        expect(await overflows(page), path).toBe(false);
        expect(await axeViolations(page), path).toEqual([]);
      }
    });
  });
}

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the settings can be read and moved between, and the language changed', async ({ page }) => {
    await signInAsAlice(page, `${SETTINGS}/general`);
    await page.getByRole('main').getByLabel('Language').selectOption('de');
    await page.getByRole('main').getByRole('button', { name: 'Change language' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Allgemein' })).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Einstellungen' })
      .getByRole('link', { name: 'Profil' })
      .click();
    await expect(page.getByLabel('E-Mail-Adresse')).toHaveValue('alice@example.test');
  });
});

test('the account routes refuse other sites, forms, other values and visitors', async ({
  page,
  request,
  baseURL,
}) => {
  await signInAsAlice(page, '/account');
  await expect(page.getByTestId('username')).toHaveText('alice');
  const json = { origin: String(baseURL), 'content-type': 'application/json' };
  const routes = [
    { method: 'PUT', url: '/api/account/profile', good: { name: 'Mallory' } },
    { method: 'POST', url: '/api/account/password-reset-emails', good: { locale: 'en' } },
  ] as const;
  for (const { method, url, good } of routes) {
    const send = (headers: Record<string, string>, data: unknown, from = page.request) =>
      from.fetch(url, { method, headers, data: JSON.stringify(data) });
    const foreign = { ...json, origin: 'http://evil.example.test' };
    expect((await send(foreign, good)).status(), url).toBe(403);
    const form = { ...json, 'content-type': 'application/x-www-form-urlencoded' };
    expect((await send(form, good)).status(), url).toBe(403);
    // Whose account it is, and its address, are never the browser's to say.
    for (const extra of [{ email: 'mallory@example.test' }, { username: 'bob' }]) {
      expect((await send(json, { ...good, ...extra })).status(), url).toBe(422);
    }
    expect((await send(json, { ...good, padding: 'x'.repeat(64 * 1024) })).status(), url).toBe(413);
    expect((await send(json, good, request)).status(), url).toBe(401);
  }
  await page.reload();
  await expect(page.getByLabel('Full name')).not.toHaveValue('Mallory');
});
