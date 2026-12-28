import { readTokens } from '@workspace/design-tokens';
import { expect, test } from '@playwright/test';
import { password } from './support.ts';

// Keycloak's login page with the app's login theme (docs/adr/0026), in the browser: the colours of
// the theme file, the logo area, and the app's language. The password is still typed on Keycloak's
// page; the web app has no password form.

const tokens = readTokens();

/** `#1d4ed8` as the browser reports a computed colour: `rgb(29, 78, 216)`. */
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
}

test("the login page has the app's colours and logo", async ({ page }) => {
  await page.goto('/auth/login?returnTo=/account');
  await expect(page.locator('#kc-form-login')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('#kc-page-title')).toHaveText('Sign in');
  await expect(page.locator('body')).toHaveCSS('background-color', rgb(tokens.color.background));
  await expect(page.locator('#kc-login')).toHaveCSS('background-color', rgb(tokens.color.primary));
  await expect(page.locator('#kc-login')).toHaveCSS(
    'color',
    rgb(tokens.color['primary-foreground']),
  );
  // The card's border and the font are the theme file's; Keycloak's own has neither.
  await expect(page.locator('.pf-v5-c-login__main')).toHaveCSS(
    'border-left-color',
    rgb(tokens.color.border),
  );
  const font = await page
    .locator('#username')
    .evaluate((input) => getComputedStyle(input).fontFamily);
  expect(font.replaceAll(/["']/g, '')).toBe(tokens.font.sans.replaceAll(/["']/g, ''));
  const logo = await page.locator('#kc-header-wrapper').evaluate((header) => {
    const style = getComputedStyle(header, '::before');
    return {
      mask: style.maskImage || style.getPropertyValue('-webkit-mask-image'),
      colour: style.backgroundColor,
      height: style.height,
    };
  });
  expect(logo.mask).toContain('/login/app/img/logo.svg');
  expect(logo.colour).toBe(rgb(tokens.color.primary));
  expect(logo.height).not.toBe('0px');
});

test("the login page follows the app's language, and signs in as before", async ({
  page,
  baseURL,
}) => {
  expect(password, 'E2E_USER_PASSWORD (run with pnpm web:e2e)').not.toBe('');
  await page.goto('/');
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  const banner = page.getByRole('banner');
  await expect(banner.getByLabel('Language')).toHaveAttribute('data-ready', 'true');
  await banner.getByLabel('Language').selectOption('de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');

  await page.goto('/auth/login?returnTo=/account');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.locator('#kc-page-title')).toHaveText('Anmelden');
  // The password field is Keycloak's, on Keycloak's origin: never one of the web app.
  expect(new URL(page.url()).origin).not.toBe(new URL(String(baseURL)).origin);
  expect(new URL(page.url()).pathname).toMatch(/^\/realms\//);
  await page.locator('#username').fill('alice');
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(`${String(baseURL)}/account`);
  await expect(page.getByTestId('username')).toHaveText('alice');
  for (const path of ['/account', '/']) {
    await page.goto(path);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
  }
});
