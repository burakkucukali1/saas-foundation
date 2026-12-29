import AxeBuilder from '@axe-core/playwright';
import { readTokens, type Tokens } from '@workspace/design-tokens';
import { expect, test, type Page } from '@playwright/test';
import { password, pickLanguage } from './support.ts';

// Keycloak's login page with the app's login theme (docs/adr/0026), in the browser: the colours of
// the theme file, the logo area, and the app's language. The password is still typed on Keycloak's
// page; the web app has no password form.

const tokens = readTokens();

/** `#1d4ed8` as the browser reports a computed colour: `rgb(29, 78, 216)`. */
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
}

/** The login page in one colour set of the theme file: its colours, font and logo. */
async function expectLoginTheme(page: Page, colors: Tokens['color']): Promise<void> {
  await page.goto('/auth/login?returnTo=/account');
  await expect(page.locator('#kc-form-login')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('#kc-page-title')).toHaveText('Sign in');
  await expect(page.locator('body')).toHaveCSS('background-color', rgb(colors.background));
  await expect(page.locator('body')).toHaveCSS('color', rgb(colors.foreground));
  await expect(page.locator('#kc-login')).toHaveCSS('background-color', rgb(colors.primary));
  await expect(page.locator('#kc-login')).toHaveCSS('color', rgb(colors['primary-foreground']));
  // The card's border, background and the font are the theme file's; Keycloak's own differ.
  const card = page.locator('.pf-v5-c-login__main');
  await expect(card).toHaveCSS('border-left-color', rgb(colors.border));
  await expect(card).toHaveCSS('background-color', rgb(colors.card));
  // The form's fields and the language select take the theme's surface and text, not PatternFly's.
  // PatternFly paints a field's surface on its wrapper; the field itself is transparent.
  for (const field of ['#username', '#password', '#login-select-toggle']) {
    const wrapper = page.locator('.pf-v5-c-form-control', { has: page.locator(field) });
    await expect(wrapper, field).toHaveCSS('background-color', rgb(colors.card));
    await expect(page.locator(field), field).toHaveCSS('color', rgb(colors.foreground));
  }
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
  expect(logo.colour).toBe(rgb(colors.primary));
  expect(logo.height).not.toBe('0px');
}

// The login page cannot read the app's stored choice of light or dark, so it follows the device
// (docs/adr/0046): the theme file's light colours on a light device, its dark ones on a dark one.
for (const scheme of ['light', 'dark'] as const) {
  test.describe(`on a ${scheme} device`, () => {
    test.use({ colorScheme: scheme });

    test("the login page has the app's colours and logo, and passes axe's contrast check", async ({
      page,
    }) => {
      await expectLoginTheme(page, scheme === 'dark' ? tokens.colorDark : tokens.color);
      // axe skips empty fields: with text in one, its contrast is checked too.
      await page.locator('#username').fill('fictional-user');
      const contrast = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
      const failing = contrast.violations.flatMap((violation) =>
        violation.nodes.map((node) => `${node.html}: ${node.failureSummary ?? ''}`),
      );
      expect(failing).toEqual([]);
    });
  });
}

test("the login page follows the app's language, and signs in as before", async ({
  page,
  baseURL,
}) => {
  expect(password, 'E2E_USER_PASSWORD (run with pnpm web:e2e)').not.toBe('');
  await page.goto('/');
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await pickLanguage(page, 'Language', 'Deutsch');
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
