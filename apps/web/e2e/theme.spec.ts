import AxeBuilder from '@axe-core/playwright';
import { readTokens } from '@workspace/design-tokens';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { signInAsAlice } from './support.ts';

// Light, dark or the system's mode (docs/adr/0043), in the browser as a viewer uses it: the header's
// menu in both layouts, the choice kept over a reload, the system setting followed, no flash of the
// wrong mode, the theme file's colours in both modes, and axe's checks (contrast included) in both.

const tokens = readTokens();

/** `#1d4ed8` as the browser reports a computed colour: `rgb(29, 78, 216)`. */
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
}

/** Content-Security-Policy violations the browser reported: next-themes' script must carry the nonce. */
function watchPolicy(page: Page): string[] {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) {
      violations.push(message.text());
    }
  });
  return violations;
}

/**
 * Notes, in the page, whether `<html>` had the `dark` class before the parser reached the header:
 * then the page never painted in light first. Runs before the page's own scripts.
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

async function firstPaint(page: Page): Promise<unknown> {
  return page.evaluate((): unknown => Reflect.get(window, 'themeSeen'));
}

async function newPage(browser: Browser, colorScheme: 'light' | 'dark'): Promise<Page> {
  const context = await browser.newContext({ colorScheme });
  const page = await context.newPage();
  await watchFirstPaint(page);
  return page;
}

async function expectMode(page: Page, mode: 'light' | 'dark'): Promise<void> {
  const html = page.locator('html');
  if (mode === 'dark') await expect(html).toHaveClass(/(?:^|\s)dark(?:\s|$)/);
  else await expect(html).not.toHaveClass(/(?:^|\s)dark(?:\s|$)/);
  const colors = mode === 'dark' ? tokens.colorDark : tokens.color;
  await expect(page.locator('body')).toHaveCSS('background-color', rgb(colors.background));
  await expect(page.locator('body')).toHaveCSS('color', rgb(colors.foreground));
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

/** Opens the header's theme menu with the pointer; returns the menu. */
async function openThemeMenu(page: Page): Promise<Locator> {
  const trigger = page.getByRole('banner').getByRole('button', { name: 'Theme' });
  await expect(trigger).toHaveAttribute('data-ready', 'true');
  await trigger.click();
  const menu = page.getByRole('menu', { name: 'Theme' });
  await expect(menu).toBeVisible();
  // The menu fades and zooms in; its colours are final when that ends.
  await menu.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
  });
  return menu;
}

async function choose(page: Page, choice: 'Light' | 'Dark' | 'System'): Promise<void> {
  const menu = await openThemeMenu(page);
  await menu.getByRole('menuitemradio', { name: choice }).click();
  await expect(menu).toBeHidden();
}

test('a dark system gets dark mode before the first paint, with the dark colours, and passes axe', async ({
  browser,
}) => {
  const page = await newPage(browser, 'dark');
  const violations = watchPolicy(page);
  await page.goto('/');
  await expectMode(page, 'dark');
  expect(await firstPaint(page)).toEqual({ dark: true, beforeContent: true });
  await expectAxeClean(page);
  // The page's own components take the dark colours: the header and the hero's main button.
  await expect(page.getByRole('banner')).toHaveCSS('background-color', rgb(tokens.colorDark.card));
  await expect(page.getByRole('main').getByRole('link', { name: 'Get started' }).first()).toHaveCSS(
    'background-color',
    rgb(tokens.colorDark.primary),
  );
  expect(violations).toEqual([]);
});

test('choosing dark applies at once, survives a reload, follows into the app area, and System follows the device again', async ({
  browser,
}) => {
  const page = await newPage(browser, 'light');
  const violations = watchPolicy(page);
  await page.goto('/');
  await expectMode(page, 'light');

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
  expect(await firstPaint(page)).toEqual({ dark: true, beforeContent: true });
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

  // The signed-in app area has the same menu, and the choice.
  await signInAsAlice(page, '/app');
  await expect(page.getByTestId('tenant-list')).toBeVisible();
  await expectMode(page, 'dark');
  expect(await firstPaint(page)).toEqual({ dark: true, beforeContent: true });
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCSS(
    'background-color',
    rgb(tokens.colorDark.muted),
  );
  await expectAxeClean(page);

  // System: the device is light here.
  await choose(page, 'System');
  await expectMode(page, 'light');
  await page.reload();
  await expectMode(page, 'light');
  await expectAxeClean(page);
  expect(violations).toEqual([]);
});

test('a chosen light mode wins over a dark system, also after a reload', async ({ browser }) => {
  const page = await newPage(browser, 'dark');
  await page.goto('/');
  await expectMode(page, 'dark');
  await choose(page, 'Light');
  await expectMode(page, 'light');
  await page.reload();
  await expectMode(page, 'light');
  await expectAxeClean(page);
});

test('the theme menu works from the keyboard and tells screen readers the choice', async ({
  browser,
}) => {
  const page = await newPage(browser, 'light');
  await page.goto('/');
  const trigger = page.getByRole('banner').getByRole('button', { name: 'Theme' });
  await expect(trigger).toHaveAttribute('data-ready', 'true');
  await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
  await trigger.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Theme' });
  await expect(menu).toBeVisible();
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

test('the theme menu speaks German on a German page', async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: 'light', locale: 'de-DE' });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  const trigger = page.getByRole('banner').getByRole('button', { name: 'Farbschema' });
  await expect(trigger).toHaveAttribute('data-ready', 'true');
  await trigger.click();
  const menu = page.getByRole('menu', { name: 'Farbschema' });
  await expect(menu.getByRole('menuitemradio')).toHaveText(['Hell', 'Dunkel', 'System']);
});
