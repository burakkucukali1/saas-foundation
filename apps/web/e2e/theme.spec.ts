import AxeBuilder from '@axe-core/playwright';
import { readTokens } from '@workspace/design-tokens';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { signInAsAlice } from './support.ts';

// Light, dark or the system's mode (docs/adr/0043), in the browser as a viewer uses it: the header's
// menu in both layouts, the choice kept over a reload, the system setting followed (also when it
// changes), no flash of the wrong mode, the theme file's colours in both modes, and axe's checks
// (contrast included) in both. Each describe block sets the device's mode for its pages.

const tokens = readTokens();

/** `#1d4ed8` as the browser reports a computed colour: `rgb(29, 78, 216)`. */
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
}

/**
 * Errors the web app's pages reported: CSP violations (next-themes' script must carry the nonce),
 * hydration mismatches and uncaught exceptions. Keycloak's pages, on another origin, are not ours.
 */
function watchErrors(page: Page, baseURL: string | undefined): string[] {
  const errors: string[] = [];
  const origin = new URL(String(baseURL)).origin;
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const where = message.location().url;
    if (where === '' || where.startsWith(origin)) errors.push(message.text());
  });
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  return errors;
}

/**
 * Notes, in the page, whether `<html>` got the `dark` class, and whether that was before the parser
 * reached the header: then the page never painted in light first. A page that stays light records
 * no `dark` at all, so a flash into dark shows too. Runs before the page's own scripts, again on
 * every load.
 */
async function watchFirstPaint(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen = { dark: false, beforeContent: false };
    Reflect.set(window, 'themeSeen', seen);
    new MutationObserver((_records, observer) => {
      if (document.documentElement.classList.contains('dark')) {
        seen.dark = true;
        seen.beforeContent = document.querySelector('header') === null;
        observer.disconnect();
      }
    }).observe(document, { attributes: true, attributeFilter: ['class'], subtree: true });
  });
}

/** What watchFirstPaint saw on this page: dark from the start, or never dark. */
async function expectFirstPaint(page: Page, mode: 'light' | 'dark'): Promise<void> {
  const seen = await page.evaluate((): unknown => Reflect.get(window, 'themeSeen'));
  expect(seen).toEqual(
    mode === 'dark' ? { dark: true, beforeContent: true } : { dark: false, beforeContent: false },
  );
}

function themeButton(page: Page, name = 'Theme'): Locator {
  return page.getByRole('banner').getByRole('button', { name });
}

/** The page's mode: the class, the body's colours, and the button's icon (a sun, or a moon). */
async function expectMode(page: Page, mode: 'light' | 'dark'): Promise<void> {
  const html = page.locator('html');
  if (mode === 'dark') await expect(html).toHaveClass(/(?:^|\s)dark(?:\s|$)/);
  else await expect(html).not.toHaveClass(/(?:^|\s)dark(?:\s|$)/);
  const colors = mode === 'dark' ? tokens.colorDark : tokens.color;
  await expect(page.locator('body')).toHaveCSS('background-color', rgb(colors.background));
  await expect(page.locator('body')).toHaveCSS('color', rgb(colors.foreground));
  const sun = themeButton(page).locator('svg').first();
  const moon = themeButton(page).locator('svg').last();
  await expect(mode === 'dark' ? moon : sun).toBeVisible();
  await expect(mode === 'dark' ? sun : moon).toBeHidden();
}

async function expectAxeClean(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

/**
 * axe on the open menu: contrast, roles and names. Radix renders it into a portal at the end of the
 * body, outside the landmarks, as a popup of the button that opened it; so `region` (all content in
 * landmarks) does not apply to it.
 */
async function expectMenuAxeClean(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .include('[data-slot="dropdown-menu-content"]')
    .disableRules(['region'])
    .analyze();
  expect(
    results.violations.map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => node.failureSummary ?? '').join(' | ')}`,
    ),
  ).toEqual([]);
}

/** Waits until the open menu has faded and zoomed in: its colours are final then. */
async function settled(menu: Locator): Promise<Locator> {
  await expect(menu).toBeVisible();
  await menu.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
  });
  return menu;
}

/** Opens the header's theme menu with the pointer; returns the menu. */
async function openThemeMenu(page: Page): Promise<Locator> {
  const trigger = themeButton(page);
  await expect(trigger).toHaveAttribute('data-ready', 'true');
  await trigger.click();
  return settled(page.getByRole('menu', { name: 'Theme' }));
}

async function choose(page: Page, choice: 'Light' | 'Dark' | 'System'): Promise<void> {
  const menu = await openThemeMenu(page);
  await menu.getByRole('menuitemradio', { name: choice }).click();
  await expect(menu).toBeHidden();
}

test.describe('on a dark device', () => {
  test.use({ colorScheme: 'dark' });

  test('the page is dark before the first paint, with the dark colours, and passes axe', async ({
    page,
    baseURL,
  }) => {
    const errors = watchErrors(page, baseURL);
    await watchFirstPaint(page);
    await page.goto('/');
    await expectMode(page, 'dark');
    await expectFirstPaint(page, 'dark');
    await expectAxeClean(page);
    // The page's own components take the dark colours: the header and the hero's main button.
    await expect(page.getByRole('banner')).toHaveCSS(
      'background-color',
      rgb(tokens.colorDark.card),
    );
    await expect(
      page.getByRole('main').getByRole('link', { name: 'Get started' }).first(),
    ).toHaveCSS('background-color', rgb(tokens.colorDark.primary));
    expect(errors).toEqual([]);
  });

  test('a chosen light mode wins over the device, from the first paint after a reload', async ({
    page,
    baseURL,
  }) => {
    const errors = watchErrors(page, baseURL);
    await watchFirstPaint(page);
    await page.goto('/');
    await expectMode(page, 'dark');
    await choose(page, 'Light');
    await expectMode(page, 'light');
    await page.reload();
    await expectMode(page, 'light');
    await expectFirstPaint(page, 'light');
    // `light` on <html> turns off the device's dark mode for the `dark:` styles too (docs/adr/0046).
    await expect(page.locator('html')).toHaveClass(/(?:^|\s)light(?:\s|$)/);
    await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toHaveCSS(
      'border-left-color',
      rgb(tokens.color.border),
    );
    await expectAxeClean(page);
    expect(errors).toEqual([]);
  });

  test('from the keyboard, the menu highlights its items in the dark colours and passes axe', async ({
    page,
  }) => {
    await page.goto('/');
    const trigger = themeButton(page);
    await expect(trigger).toHaveAttribute('data-ready', 'true');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const menu = await settled(page.getByRole('menu', { name: 'Theme' }));
    const light = menu.getByRole('menuitemradio', { name: 'Light' });
    await expect(light).toBeFocused();
    await expect(light).toHaveCSS('background-color', rgb(tokens.colorDark.accent));
    await expect(light).toHaveCSS('color', rgb(tokens.colorDark['accent-foreground']));
    await expectMenuAxeClean(page);
  });
});

test.describe('on a light device', () => {
  test.use({ colorScheme: 'light' });

  test('choosing dark applies at once, survives a reload and follows into the app area; System follows the device, also when it changes', async ({
    page,
    baseURL,
  }) => {
    const errors = watchErrors(page, baseURL);
    await watchFirstPaint(page);
    await page.goto('/');
    await expectMode(page, 'light');
    await expectFirstPaint(page, 'light');

    // The menu: a radio group with System chosen, in the theme file's light colours, passing axe.
    let menu = await openThemeMenu(page);
    await expect(menu.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(menu).toHaveCSS('background-color', rgb(tokens.color.popover));
    await expect(menu).toHaveCSS('color', rgb(tokens.color['popover-foreground']));
    await expectMenuAxeClean(page);
    await menu.getByRole('menuitemradio', { name: 'Dark' }).click();
    await expect(menu).toBeHidden();
    await expectMode(page, 'dark');

    await page.reload();
    await expectMode(page, 'dark');
    await expectFirstPaint(page, 'dark');
    menu = await openThemeMenu(page);
    await expect(menu.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(menu).toHaveCSS('background-color', rgb(tokens.colorDark.popover));
    await expect(menu).toHaveCSS('color', rgb(tokens.colorDark['popover-foreground']));
    await expectMenuAxeClean(page);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();

    // The signed-in app area has the same menu, and the choice. Signing in ends with a full load.
    await signInAsAlice(page, '/app');
    await expect(page.getByTestId('tenant-list')).toBeVisible();
    await expectMode(page, 'dark');
    await expectFirstPaint(page, 'dark');
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCSS(
      'background-color',
      rgb(tokens.colorDark.muted),
    );
    await expectAxeClean(page);

    // System: the device is light, and the page follows when the device changes.
    await choose(page, 'System');
    await expectMode(page, 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expectMode(page, 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await expectMode(page, 'light');
    await page.reload();
    await expectMode(page, 'light');
    await expectFirstPaint(page, 'light');
    await expectAxeClean(page);
    expect(errors).toEqual([]);
  });

  test('the theme menu works from the keyboard and tells screen readers the choice', async ({
    page,
  }) => {
    await page.goto('/');
    const trigger = themeButton(page);
    await expect(trigger).toHaveAttribute('data-ready', 'true');
    await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const menu = await settled(page.getByRole('menu', { name: 'Theme' }));
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    // Radix focuses the first item; the radios are Light, Dark, System, in that order.
    await expect(menu.getByRole('menuitemradio')).toHaveText(['Light', 'Dark', 'System']);
    await expect(menu.getByRole('menuitemradio', { name: 'Light' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitemradio', { name: 'Dark' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toBeHidden();
    await expectMode(page, 'dark');
    await expect(trigger).toBeFocused();
  });
});

// Without JavaScript nothing sets a class on <html>: the page follows the device's colour scheme as
// a whole, the theme's variables and shadcn/ui's `dark:` styles alike, and the menu button that
// would need a script is not there (docs/adr/0046).
for (const scheme of ['dark', 'light'] as const) {
  test.describe(`without JavaScript, on a ${scheme} device`, () => {
    test.use({ javaScriptEnabled: false, colorScheme: scheme });

    test('the page follows the device as a whole, and shows no menu button', async ({ page }) => {
      const colors = scheme === 'dark' ? tokens.colorDark : tokens.color;
      await page.goto('/');
      expect(await page.locator('html').getAttribute('class')).toBeNull();
      await expect(page.locator('body')).toHaveCSS('background-color', rgb(colors.background));
      await expect(page.locator('body')).toHaveCSS('color', rgb(colors.foreground));
      const banner = page.getByRole('banner');
      await expect(banner).toHaveCSS('background-color', rgb(colors.card));
      await expect(
        page.getByRole('main').getByRole('link', { name: 'Get started' }).first(),
      ).toHaveCSS('background-color', rgb(colors.primary));
      // An outline button's border is `dark:border-input` in dark mode: the `dark:` variant follows
      // the device too, so the page is never half dark.
      await expect(banner.getByRole('link', { name: 'Sign in' })).toHaveCSS(
        'border-left-color',
        rgb(scheme === 'dark' ? colors.input : colors.border),
      );
      await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
      // The page's own text: the hero's heading in the foreground colour.
      await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveCSS(
        'color',
        rgb(colors.foreground),
      );
      for (const name of ['Theme', 'Language:']) {
        const button = banner.getByRole('button', { name, includeHidden: true });
        await expect(button, name).toHaveCount(1);
        await expect(button, name).toBeHidden();
      }
      // axe needs a script in the page; packages/ui's gallery runs it on the same case, a page
      // without a class on a dark or light system (pnpm ui:test).
    });
  });
}

test.describe('in German', () => {
  test.use({ colorScheme: 'light', locale: 'de-DE' });

  test('the theme menu speaks German', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    const trigger = themeButton(page, 'Farbschema');
    await expect(trigger).toHaveAttribute('data-ready', 'true');
    await trigger.click();
    const menu = await settled(page.getByRole('menu', { name: 'Farbschema' }));
    await expect(menu.getByRole('menuitemradio')).toHaveText(['Hell', 'Dunkel', 'System']);
  });
});
