import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { listMailpit } from '@workspace/testing';
import {
  password,
  pickLanguage,
  signInAs,
  signInAsAlice,
  still,
  toast,
  TWO_FACTOR_USER,
} from './support.ts';

// Two-factor authentication (docs/adr/0053) through the whole stack: set up and used on Keycloak's
// pages in the app's theme, shown and turned off in the app, and told by email through the
// notification service, which reads the changes from Keycloak.

const MAILPIT = process.env['E2E_MAILPIT_URL'] ?? '';
const SECURITY = '/account/security';
/** Keycloak's record is read, the email queued and sent, each in its own round. */
const MAIL = { timeout: 20_000 };

/** An authenticator app: the codes of a key (RFC 6238), each used once, as Keycloak demands. */
class AuthenticatorApp {
  readonly #key: Buffer;
  #lastStep = 0;

  constructor(base32: string) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = '';
    for (const character of base32.replace(/\s/g, '')) {
      bits += alphabet.indexOf(character).toString(2).padStart(5, '0');
    }
    this.#key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  }

  /** A code not given before. Keycloak also takes the next one, so this rarely has to wait. */
  async code(): Promise<string> {
    const step = Math.max(this.#lastStep + 1, Math.floor(Date.now() / 30_000));
    const early = (step - 1) * 30_000 - Date.now();
    if (early > 0) await new Promise((resolve) => setTimeout(resolve, early + 1000));
    this.#lastStep = step;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const mac = createHmac('sha1', this.#key).update(counter).digest();
    const start = (mac.at(-1) ?? 0) & 15;
    return String((mac.readUInt32BE(start) & 0x7fffffff) % 1_000_000).padStart(6, '0');
  }
}

/** The page passes axe in light and dark, and fits a phone; it is left light and wide. */
async function expectAccessible(page: Page, name: string): Promise<void> {
  const background = (): Promise<string> =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.emulateMedia({ colorScheme: 'light' });
  const light = await background();
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    // The app follows the change with a script, so a moment later.
    const seen = expect.poll(background, `${name}: dark differs from light`);
    await (colorScheme === 'dark' ? seen.not.toBe(light) : seen.toBe(light));
    await still(page);
    const { violations } = await new AxeBuilder({ page }).analyze();
    const found = violations.map(
      ({ id, nodes }) => `${id}: ${nodes.map((node) => node.html).join(' ')}`,
    );
    expect(found, `${name}, ${colorScheme}`).toEqual([]);
  }
  const wide = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.setViewportSize({ width: 360, height: 740 });
  const overflowing = await page.evaluate(() =>
    document.documentElement.scrollWidth <= window.innerWidth
      ? []
      : [...document.body.querySelectorAll('*')]
          .filter((element) => element.getBoundingClientRect().right > window.innerWidth)
          .map((element) => element.outerHTML.slice(0, 120)),
  );
  expect(overflowing, `${name}, on a phone`).toEqual([]);
  await page.setViewportSize(wide);
}

/** The user's sign-in in a browser of its own, up to the second factor. */
async function signInElsewhere(browser: Browser, baseURL: string): Promise<Page> {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await signInAs(page, TWO_FACTOR_USER, SECURITY);
  return page;
}

/** Chooses the language of Keycloak's page, by its code: the names differ per language. */
async function pageLanguage(page: Page, locale: 'en' | 'de' | 'tr'): Promise<void> {
  const option = page.locator(`#login-select-toggle option[value*="kc_locale=${locale}"]`);
  const value = await option.getAttribute('value');
  await page.locator('#login-select-toggle').selectOption(value);
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
}

async function subjects(): Promise<string[]> {
  return (await listMailpit(MAILPIT))
    .filter((mail) => mail.to.includes(`${TWO_FACTOR_USER}@example.test`))
    .map((mail) => mail.subject);
}

async function keyOf(page: Page): Promise<string> {
  return (await page.locator('#kc-totp-secret-key').innerText()).trim();
}

async function codesOf(page: Page, title = 'Save your recovery codes'): Promise<string[]> {
  await expect(page.locator('#kc-page-title')).toHaveText(title);
  const codes = await page.locator('#kc-recovery-codes-list code').allInnerTexts();
  expect(codes).toHaveLength(12);
  return codes;
}

test('a user sets up two-factor authentication, signs in with it, and turns it off', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  expect(TWO_FACTOR_USER, 'E2E_TWO_FACTOR_USER (run with pnpm web:e2e)').not.toBe('');
  const origin = String(baseURL);
  const card = page.getByTestId('two-factor');
  const status = page.getByTestId('two-factor-status');
  const setUp = card.getByRole('link', { name: 'Set up two-factor authentication' });
  const remaining = page.getByTestId('recovery-codes-remaining');
  let app: AuthenticatorApp;
  let codes: string[] = [];

  await test.step('the setup page shows a QR code and a key to copy, and can be left', async () => {
    await signInAs(page, TWO_FACTOR_USER, SECURITY);
    await expect(status).toHaveText('Not enabled');
    await setUp.click();
    await expect(page.locator('#kc-page-title')).toHaveText('Set up two-factor authentication');
    await expect(page.getByRole('img', { name: 'QR code with the setup key' })).toBeVisible();
    await expectAccessible(page, 'setup');

    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(page.url()).origin,
    });
    await page.getByRole('button', { name: 'Copy key' }).click();
    await expect(page.getByRole('status')).toHaveText('Copied.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      (await keyOf(page)).replace(/\s/g, ''),
    );

    await pageLanguage(page, 'de');
    await expect(page.locator('#kc-page-title')).toHaveText(
      'Zwei-Faktor-Authentifizierung einrichten',
    );
    await expectAccessible(page, 'setup in German');
    await pageLanguage(page, 'tr');
    await expect(page.locator('#kc-page-title')).toHaveText(
      'İki faktörlü kimlik doğrulamayı kurun',
    );
    await expectAccessible(page, 'setup in Turkish');
    await pageLanguage(page, 'en');
    await expect(page.locator('#kc-page-title')).toHaveText('Set up two-factor authentication');

    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText('You cancelled. Nothing was changed.')).toBeVisible();
    await expect(page).toHaveURL(`${origin}${SECURITY}`);
    await expect(status).toHaveText('Not enabled');
  });

  await test.step('a right code turns it on, and the recovery codes are shown once', async () => {
    await setUp.click();
    app = new AuthenticatorApp(await keyOf(page));
    const code = page.getByLabel('Six-digit code');
    // Letters and spaces, as apps show them, are dropped.
    await code.fill('12 34x');
    await expect(code).toHaveValue('1234');
    await code.fill('123 456 7');
    await expect(code).toHaveValue('123456');
    await code.fill('000 000');
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.locator('#input-error-otp-code')).toContainText('This code is not correct');
    await expect(code).toHaveAttribute('aria-invalid', 'true');
    await expectAccessible(page, 'setup with a wrong code');
    // The key stays the same, so the app does not have to be set up again.
    await code.fill(await app.code());
    await page.getByRole('button', { name: 'Verify' }).click();

    codes = await codesOf(page);
    await expect(page.getByText('to activate your account')).toHaveCount(0);
    await expectAccessible(page, 'recovery codes');
    await page.getByRole('button', { name: 'Copy codes' }).click();
    await expect(page.getByRole('status')).toHaveText('Copied.');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied.split(/\r?\n/)).toEqual(
      codes.map((each, index) => `${String(index + 1)}. ${each}`),
    );
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download codes' }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('recovery-codes.txt');
    const file = readFileSync(await download.path(), 'utf8');
    for (const each of codes) expect(file).toContain(each);

    // Not without saying that they are saved.
    await page.getByRole('button', { name: 'Finish' }).click();
    await expect(page.locator('#kc-recovery-codes-list')).toBeVisible();
    await page.getByLabel('I have saved these codes').check();
    await page.getByRole('button', { name: 'Finish' }).click();
    await expect(toast(page, 'success')).toHaveText('Two-factor authentication is on.');
    await expect(page).toHaveURL(`${origin}${SECURITY}`);
    await expect(status).toHaveText('Enabled');
    await expect(remaining).toHaveText('12 of 12 codes left');
    await page.reload();
    await expect(status).toHaveText('Enabled');
    await expect(toast(page, 'success')).toHaveCount(0);
    await expectAccessible(page, 'security page');
    await expect.poll(subjects, MAIL).toEqual(['Two-factor authentication is on']);
  });

  await test.step('signing in then needs a code from the app', async () => {
    const other = await signInElsewhere(browser, origin);
    const code = other.getByLabel('Six-digit code from your authenticator app');
    await code.fill('000000');
    await other.locator('#kc-login').click();
    await expect(other.locator('#input-error-otp')).toContainText('This code is not correct');
    await expectAccessible(other, 'sign-in with a wrong code');
    // The password alone opened nothing.
    const turnOff = await other.request.delete(`${origin}/api/account/two-factor`, {
      headers: { origin },
    });
    expect(turnOff.status()).toBe(401);
    await code.fill(await app.code());
    await other.locator('#kc-login').click();
    await expect(other).toHaveURL(`${origin}${SECURITY}`);
    await other.context().close();
  });

  await test.step('or a recovery code, chosen with the keyboard, which is then used up', async () => {
    const other = await signInElsewhere(browser, origin);
    await other.getByRole('link', { name: 'Use another way to sign in' }).click();
    const choice = other.getByRole('button', { name: 'Recovery code' });
    await expect(choice).toBeVisible();
    await expectAccessible(other, 'choice of the way');
    await choice.focus();
    await other.keyboard.press('Enter');
    await other.getByLabel('Recovery code number 1 of your list').fill(codes[0] ?? '');
    await expectAccessible(other, 'recovery code');
    await other.locator('#kc-login').click();
    await expect(other.getByTestId('recovery-codes-remaining')).toHaveText('11 of 12 codes left');
    await other.context().close();
  });

  await test.step('new recovery codes replace the old ones, after a question, in German too', async () => {
    await pickLanguage(page, 'Language', 'Deutsch');
    await expect(status).toHaveText('Aktiviert');
    // One was used above.
    await expect(remaining).toHaveText('11 von 12 Codes übrig');
    await expectAccessible(page, 'security page in German');
    const renew = card.getByRole('button', { name: 'Neue Codes erstellen' });
    const question = page.getByRole('alertdialog', {
      name: 'Neue Wiederherstellungscodes erstellen?',
    });
    // From the keyboard: opened, left without a change, and the focus is back.
    await renew.focus();
    await page.keyboard.press('Enter');
    await expect(question).toBeVisible();
    await expectAccessible(page, 'question about new codes');
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(renew).toBeFocused();

    await renew.click();
    await question.getByRole('button', { name: 'Neue Codes erstellen' }).click();
    await codesOf(page, 'Wiederherstellungscodes speichern');
    await expectAccessible(page, 'recovery codes in German');
    await page.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(page.getByText('Sie haben abgebrochen. Es wurde nichts geändert.')).toBeVisible();

    await renew.click();
    await question.getByRole('button', { name: 'Neue Codes erstellen' }).click();
    const renewed = await codesOf(page, 'Wiederherstellungscodes speichern');
    expect(renewed).not.toContain(codes[1]);
    await page.getByLabel('Ich habe diese Codes gespeichert').check();
    await page.getByRole('button', { name: 'Fertigstellen' }).click();
    await expect(toast(page, 'success')).toHaveText('Ihre Wiederherstellungscodes sind bereit.');
    await expect(remaining).toHaveText('12 von 12 Codes übrig');
    // In the language the user has now, not the one of the setup.
    await expect
      .poll(subjects, MAIL)
      .toEqual(['Two-factor authentication is on', 'Sie haben neue Wiederherstellungscodes']);
    await pickLanguage(page, 'Sprache', 'English');
    await expect(status).toHaveText('Enabled');

    // Keycloak has kept the user's German, also for another browser.
    const other = await signInElsewhere(browser, origin);
    await expect(other.locator('html')).toHaveAttribute('lang', 'de');
    await pageLanguage(other, 'en');
    await other.getByRole('link', { name: 'Use another way to sign in' }).click();
    await other.getByRole('button', { name: 'Recovery code' }).click();
    await other.getByLabel('Recovery code number 1 of your list').fill(codes[1] ?? '');
    await other.locator('#kc-login').click();
    await expect(other.locator('#input-error-recoveryCodeInput')).toContainText('is not correct');
    await other.context().close();
  });

  await test.step('turning it off asks for a confirmation, and says when it fails', async () => {
    const turnOff = card.getByRole('button', { name: 'Turn off' });
    const question = page.getByRole('alertdialog', { name: 'Turn off two-factor authentication?' });
    // The answers are given here, one after the other.
    const route = '**/api/account/two-factor';
    let answer = { status: 502, code: 'fictional' };
    let release: () => void = () => undefined;
    await page.route(route, async (request) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      await request.fulfill({
        status: answer.status,
        contentType: 'application/problem+json',
        body: JSON.stringify({ title: 'Fictional', ...answer }),
      });
    });
    await turnOff.click();
    await expectAccessible(page, 'question about turning off');
    await question.getByRole('button', { name: 'Turn off' }).click();
    await expect(card.getByRole('button', { name: 'Turning off…' })).toBeDisabled();
    release();
    await expect(toast(page, 'error')).toContainText(
      'Two-factor authentication could not be turned off.',
    );
    await expect(status).toHaveText('Enabled');

    // A sign-in that is no longer recent: password and code again, then the question once more.
    answer = { status: 403, code: 'sign-in-again' };
    await turnOff.click();
    await question.getByRole('button', { name: 'Turn off' }).click();
    await expect(card.getByRole('button', { name: 'Turning off…' })).toBeDisabled();
    release();
    await page.locator('#password').fill(password);
    await page.locator('#kc-login').click();
    await page.locator('#otp').fill(await app.code());
    await page.locator('#kc-login').click();
    await expect(question).toBeVisible();
    await expect(page).toHaveURL(`${origin}${SECURITY}`);
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(status).toHaveText('Enabled');

    await page.unroute(route);
    await turnOff.click();
    await question.getByRole('button', { name: 'Turn off' }).click();
    await expect(toast(page, 'success')).toHaveText('Two-factor authentication is off.');
    await expect(status).toHaveText('Not enabled');
    await expect
      .poll(async () => (await subjects()).at(-1), MAIL)
      .toBe('Two-factor authentication is off');
    expect(await subjects()).toHaveLength(3);

    const other = await signInElsewhere(browser, origin);
    await expect(other.getByTestId('two-factor-status')).toHaveText('Not enabled');
    await other.context().close();
  });
});

test('an unknown action at Keycloak goes home, and the way back stays on this site', async ({
  page,
  baseURL,
}) => {
  await signInAsAlice(page, SECURITY);
  await expect(page.getByTestId('two-factor')).toBeVisible();
  // Not even asked of Keycloak.
  const unknown = await page.request.get(
    '/auth/two-factor?action=delete_account&returnTo=/account/security',
    { maxRedirects: 0 },
  );
  expect(unknown.status()).toBe(303);
  expect(unknown.headers()['location']).toBe(`${String(baseURL)}/`);
  await page.goto('/auth/two-factor?action=setup&returnTo=//evil.example.test');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForURL((url) => url.origin === String(baseURL));
});
