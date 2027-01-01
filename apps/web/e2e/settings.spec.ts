import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readTokens } from '@workspace/design-tokens';
import { readMailpit } from '@workspace/testing';
import {
  NORTH,
  password,
  PASSWORD_USER,
  pickLanguage,
  sidebar,
  signInAs,
  signInAsAlice,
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
  [`${SETTINGS}/general`, 'General', 'Allgemein', 'Genel'],
  [`${SETTINGS}/profile`, 'Profile', 'Profil', 'Profil'],
  [`${SETTINGS}/security`, 'Security', 'Sicherheit', 'Güvenlik'],
  [`${SETTINGS}/danger-zone`, 'Danger zone', 'Gefahrenzone', 'Tehlikeli bölge'],
  ['/account/general', 'General', 'Allgemein', 'Genel'],
  ['/account', 'Profile', 'Profil', 'Profil'],
  ['/account/security', 'Security', 'Sicherheit', 'Güvenlik'],
  ['/account/danger-zone', 'Danger zone', 'Gefahrenzone', 'Tehlikeli bölge'],
] as const;

function settingsNav(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Settings' });
}

async function axeViolations(page: Page): Promise<string[]> {
  return (await new AxeBuilder({ page }).analyze()).violations.map(
    (violation) => `${violation.id}: ${violation.help}`,
  );
}

/** The page's background in a mode, as the browser reports it. */
function background(mode: 'light' | 'dark'): string {
  const tokens = readTokens();
  const hex = (mode === 'dark' ? tokens.colorDark : tokens.color).background;
  const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
}

/** The link of the page shown stands out by its background, and no other does. */
async function expectHighlight(page: Page): Promise<void> {
  const nav = settingsNav(page);
  const clear = 'rgba(0, 0, 0, 0)';
  await page.mouse.move(0, 0);
  await expect(nav.locator('[aria-current="page"]')).not.toHaveCSS('background-color', clear);
  for (const link of await nav.locator('a:not([aria-current])').all()) {
    await expect(link).toHaveCSS('background-color', clear);
  }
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
  await expect(nav.getByRole('link')).toHaveText(['General', 'Profile', 'Security', 'Danger zone']);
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

test('the settings stand close to the sidebar, and are wider than the other pages', async ({
  page,
}) => {
  await signInAsAlice(page, `${SETTINGS}/general`);
  await expect(page.getByTestId('settings-tenant-name')).toBeVisible();
  const box = async (element: Locator): Promise<{ left: number; right: number; width: number }> => {
    await expect(element).toBeVisible();
    const found = (await element.boundingBox()) ?? { x: Number.NaN, width: Number.NaN };
    return { left: found.x, right: found.x + found.width, width: found.width };
  };
  const content = page.getByRole('main');
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of [`${SETTINGS}/general`, '/account']) {
      await page.goto(path);
      const column = await box(sidebar(page));
      const nav = await box(settingsNav(page));
      const main = await box(content);
      expect(nav.left - column.right, `${path} ${String(width)}`).toBeLessThanOrEqual(20);
      expect(main.left - nav.right, `${path} ${String(width)}`).toBeLessThanOrEqual(24);
      // Before, 544 pixels were left for it.
      expect(main.width, `${path} ${String(width)}`).toBeGreaterThan(700);
    }
    await page.goto(`/t/${NORTH.slug}/projects`);
    expect((await box(content)).width).toBeLessThanOrEqual(768);
  }
  // On a phone the navigation is above the page, and both take the whole width.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`${SETTINGS}/general`);
  const [nav, main] = [await box(settingsNav(page)), await box(content)];
  expect(main.left).toBe(nav.left);
  expect(main.width).toBe(360 - 2 * 16);
});

test('bob changes his name, which Keycloak keeps, and nothing else', async ({ page, baseURL }) => {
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
    // Not through the form: a failure above must stay the failure this test reports.
    await page.request.put('/api/account/profile', {
      headers: { origin: String(baseURL), 'content-type': 'application/json' },
      data: JSON.stringify({ name: before }),
    });
  }
  await page.reload();
  await expect(name).toHaveValue(before);
});

test('the profile form waits for the answer, and says what went wrong where it belongs', async ({
  page,
}) => {
  await signInAsAlice(page, '/account');
  const form = page.getByTestId('profile-form');
  const name = form.getByLabel('Full name');
  const save = form.getByRole('button', { name: 'Save changes' });
  await expect(save).toBeDisabled();
  // The answers are given here: alice's name stays, and no service has to break.
  let status = 502;
  let release: () => void = () => undefined;
  await page.route('**/api/account/profile', async (route) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.fulfill({
      status,
      contentType: 'application/problem+json',
      body: JSON.stringify({ title: 'Fictional', status }),
    });
  });

  await name.fill('Alice Changed');
  await save.click();
  const saving = form.getByRole('button', { name: 'Saving…' });
  await expect(saving).toBeDisabled();
  await expect(name).toHaveAttribute('readonly', '');
  release();
  await expect(toast(page, 'error')).toContainText('Your profile could not be saved.');
  await expect(name).toHaveValue('Alice Changed');
  await expect(save).toBeEnabled();
  await toast(page, 'error').getByRole('button', { name: 'Close message' }).click();
  await expect(toast(page, 'error')).toHaveCount(0);

  // A name Keycloak refuses is said at the field, until it is changed.
  status = 422;
  await save.click();
  await expect(saving).toBeDisabled();
  release();
  await expect(form.getByRole('alert')).toContainText('no special characters');
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(save).toBeDisabled();
  await expect(toast(page, 'error')).toHaveCount(0);
  await name.fill('Alice Changed Again');
  await expect(form.getByRole('alert')).toHaveCount(0);
  await expect(save).toBeEnabled();
});

test('a user has the password email sent to themselves, in their language, and its link sets a new one', async ({
  page,
  browser,
}) => {
  expect(MAILPIT, 'E2E_MAILPIT_URL (run with pnpm web:e2e)').not.toBe('');
  expect(PASSWORD_USER, 'E2E_PASSWORD_USER (run with pnpm web:e2e)').not.toBe('');
  // The run's own user: nobody else needs their password, and their daily limit starts at none.
  const address = `${PASSWORD_USER}@example.test`;
  const links = async (): Promise<string[]> =>
    (await readMailpit(MAILPIT))
      .filter((mail) => mail.to.includes(address) && mail.text.includes('/login-actions/'))
      .map((mail) => /https?:\/\/\S+\/login-actions\/\S+/.exec(mail.text)?.[0] ?? '');
  await signInAs(page, PASSWORD_USER, '/account/security');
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
  await other.locator('#username').fill(PASSWORD_USER);
  await other.locator('#password').fill(next);
  await other.locator('#kc-login').click();
  await expect(other.getByTestId('username')).toHaveText(PASSWORD_USER);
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

    test('every settings page passes axe, and fits a phone in every language', async ({ page }) => {
      // Thirty-two page loads, most of them with axe.
      test.setTimeout(180_000);
      await signInAsAlice(page, `${SETTINGS}/general`);
      await expect(page.getByTestId('settings-tenant-name')).toBeVisible();
      await expect(page.locator('body')).toHaveCSS('background-color', background(mode));
      for (const [path, heading] of PAGES) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
        expect(await axeViolations(page), path).toEqual([]);
        await expectHighlight(page);
      }
      await page.setViewportSize({ width: 360, height: 740 });
      for (const [path, heading] of PAGES) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
        expect(await overflows(page), path).toBe(false);
        await expectHighlight(page);
      }
      for (const [word, language, lang, column] of [
        ['Language', 'Deutsch', 'de', 2],
        ['Sprache', 'Türkçe', 'tr', 3],
      ] as const) {
        await pickLanguage(page, word, language);
        await expect(page.locator('html')).toHaveAttribute('lang', lang);
        for (const entry of PAGES) {
          const [path] = entry;
          await page.goto(path);
          await expect(page.getByRole('heading', { level: 1, name: entry[column] })).toBeVisible();
          expect(await overflows(page), `${path} ${lang}`).toBe(false);
          expect(await axeViolations(page), `${path} ${lang}`).toEqual([]);
        }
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
  // Turning two-factor authentication off has no body: the origin and the session decide.
  const turnOff = (origin: string, from = page.request) =>
    from.delete('/api/account/two-factor', { headers: { origin } });
  expect((await turnOff('http://evil.example.test')).status()).toBe(403);
  expect((await turnOff(String(baseURL), request)).status()).toBe(401);
  await page.reload();
  await expect(page.getByLabel('Full name')).not.toHaveValue('Mallory');
});
