import { readFileSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { parseTokens, readTokens, type Tokens } from '@workspace/design-tokens';
import { renderToStaticMarkup } from 'react-dom/server';
import * as ui from '../src/index.ts';
import { Gallery, inDark, SPECIMENS, type Expectation } from './gallery.tsx';
import type { LivePart } from './live.ts';
import { DIALOG_PARTS } from './open-dialog.tsx';
import { FORM_PARTS } from './open-form.tsx';
import { MENU_PARTS } from './open-menu.tsx';
import { SHEET_PART, SIDEBAR_PARTS, TOOLTIP_PART } from './open-sidebar.tsx';
import {
  bundleLivePage,
  compileCss,
  hashSources,
  page as htmlPage,
  PACKAGE_ROOT,
} from './support.ts';
import { TOAST_PARTS } from './toasts.tsx';

// The theme acceptance criteria of docs/adr/0016: every component takes its styles from the theme
// file, so swapping only that file restyles all of them, and no component file changes. The first
// theme is whatever packages/design-tokens/tokens.json holds now: CI runs this once with the
// default file, then again after copying fixture-theme.json over it, and checks with git that only
// that file changed (.github/workflows/ci.yml, job ui).

const themeFile = readTokens();
const fixture = parseTokens(
  JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'test-browser/fixture-theme.json'), 'utf8')),
);
/** The second run of CI: the theme file holds the fixture. */
const swapped = JSON.stringify(themeFile) === JSON.stringify(fixture);

const THEMES: readonly { name: string; tokens: Tokens }[] = [
  {
    name: swapped ? 'the theme file, swapped for the fixture' : 'the theme file',
    tokens: themeFile,
  },
  ...(swapped ? [] : [{ name: 'a fixture theme', tokens: fixture }]),
];

/** The two looks: the theme file's light colours and its dark ones (docs/adr/0043). */
type Mode = 'light' | 'dark';
const LOOKS: readonly Mode[] = ['light', 'dark'];

/**
 * How a page comes to a look (docs/adr/0043, 0046): next-themes' class on <html>, or no class
 * without JavaScript, where the system's colour scheme decides, as a whole.
 */
const MODES: readonly {
  name: string;
  htmlClass?: Mode;
  colorScheme: Mode;
  look: Mode;
}[] = [
  { name: 'light mode', htmlClass: 'light', colorScheme: 'light', look: 'light' },
  { name: 'dark mode', htmlClass: 'dark', colorScheme: 'light', look: 'dark' },
  { name: 'light mode on a dark system', htmlClass: 'light', colorScheme: 'dark', look: 'light' },
  { name: 'a light system without JavaScript', colorScheme: 'light', look: 'light' },
  { name: 'a dark system without JavaScript', colorScheme: 'dark', look: 'dark' },
];

/** The value an expectation wants from a theme in a mode. */
function wanted(expectation: Expectation, tokens: Tokens, mode: Mode): string {
  if (mode === 'light') return expectation.value(tokens);
  return (expectation.dark ?? expectation.value)(inDark(tokens));
}

const LIVE_PARTS: readonly LivePart[] = [
  ...MENU_PARTS,
  ...TOAST_PARTS,
  ...DIALOG_PARTS,
  ...FORM_PARTS,
  ...SIDEBAR_PARTS,
  TOOLTIP_PART,
  SHEET_PART,
];

const markup = renderToStaticMarkup(<Gallery />);
const sourcesBefore = hashSources();

/** What the browser computes for a CSS value, through a probe element of the same page. */
async function computed(page: Page, property: string, value: string): Promise<string> {
  return page.evaluate(
    ([name, raw]) => {
      const probe = document.createElement('div');
      probe.style.setProperty(name, raw);
      document.body.append(probe);
      const result = getComputedStyle(probe).getPropertyValue(name);
      probe.remove();
      return result;
    },
    [property, value] as const,
  );
}

test('the gallery shows every component the package exports', () => {
  const exported = Object.entries(ui)
    .filter(([name, value]) => typeof value === 'function' && /^[A-Z]/.test(name))
    .map(([name]) => name)
    .sort();
  const shown = new Set([...SPECIMENS, ...LIVE_PARTS].flatMap((specimen) => specimen.components));
  expect(exported.filter((name) => !shown.has(name))).toEqual([]);
});

for (const theme of THEMES) {
  for (const mode of MODES) {
    test(`every component takes its styles from ${theme.name}, in ${mode.name}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: mode.colorScheme });
      await page.setContent(htmlPage(await compileCss(theme.tokens), markup, mode.htmlClass));
      for (const specimen of SPECIMENS) {
        const element = page
          .locator(`[data-specimen="${specimen.id}"] ${specimen.target ?? '> *'}`)
          .first();
        if (specimen.state !== undefined) {
          await (specimen.state === 'hover' ? element.hover() : element.focus());
          for (const expectation of specimen.expect) {
            const value = wanted(expectation, theme.tokens, mode.look);
            await expectStyle(page, element, expectation.property, value);
          }
          // The focus shows as a ring too, outside the border.
          if (specimen.state === 'focus') await expect(element).not.toHaveCSS('box-shadow', 'none');
          continue;
        }
        for (const expectation of specimen.expect) {
          const { property } = expectation;
          const actual = await element.evaluate(
            (node, name) => getComputedStyle(node).getPropertyValue(name),
            property,
          );
          const expected = await computed(
            page,
            property,
            wanted(expectation, theme.tokens, mode.look),
          );
          expect(actual, `${specimen.id} ${property}`).toBe(expected);
        }
      }
    });
  }
}

test('the fixture theme differs from the theme file in every value the components use', async ({
  page,
}) => {
  test.skip(swapped, 'the theme file holds the fixture in this run');
  await page.setContent(htmlPage('', ''));
  for (const mode of LOOKS) {
    const parts = [
      ...SPECIMENS.map((specimen) => ({ id: specimen.id, expect: specimen.expect })),
      ...LIVE_PARTS.map((part) => ({ id: part.selector, expect: part.expect })),
    ];
    for (const part of parts) {
      for (const expectation of part.expect) {
        expect(
          await computed(page, expectation.property, wanted(expectation, themeFile, mode)),
          `${part.id} ${expectation.property} must change with the theme in ${mode} mode`,
        ).not.toBe(await computed(page, expectation.property, wanted(expectation, fixture, mode)));
      }
    }
  }
});

test('every colour of the fixture theme is distinct, so a wrong colour class shows', () => {
  for (const colours of [Object.values(fixture.color), Object.values(fixture.colorDark)]) {
    expect(new Set(colours).size).toBe(colours.length);
  }
});

// A dark colour equal to its light one would let a component that ignores dark mode pass. The
// default theme may share one (its input border is the same grey in both); the fixture may not.
test('every dark colour of the fixture theme differs from its light colour', () => {
  for (const [name, value] of Object.entries(fixture.colorDark)) {
    expect(value, name).not.toBe(fixture.color[name as keyof Tokens['color']]);
  }
});

// Within one run this catches a test that edits src/; CI's clean git status catches the rest.
test('no component file changed between the theme runs, and the markup is the same', () => {
  expect(hashSources()).toBe(sourcesBefore);
  expect(renderToStaticMarkup(<Gallery />)).toBe(markup);
});

test("Tailwind's default palette and spacing scale are gone: only tokens exist", async () => {
  const css = await compileCss(themeFile, ['bg-blue-500', 'text-white', 'shadow-lg']);
  expect(css).not.toContain('.bg-blue-500');
  expect(css).not.toContain('.text-white');
  expect(css).not.toMatch(/--color-(?:blue|red|white|black)/);
  expect(css).toContain('.bg-primary');
});

// An open menu (docs/adr/0047), toasts (docs/adr/0049), an open dialog (docs/adr/0050) and the
// sidebar (docs/adr/0051) need JavaScript, so the modes are next-themes' classes.
const LIVE_MODES = MODES.filter((mode) => mode.htmlClass !== undefined);
const menuScript = await bundleLivePage('open-menu.tsx');
const toastsScript = await bundleLivePage('toasts.tsx');
const dialogScript = await bundleLivePage('open-dialog.tsx');
const formScript = await bundleLivePage('open-form.tsx');
const sidebarScript = await bundleLivePage('open-sidebar.tsx');

/** Renders the open menu in a page and waits until it has faded and zoomed in. */
async function openMenu(page: Page, css: string, htmlClass?: Mode): Promise<Locator> {
  await page.setContent(htmlPage(css, '<div id="root"></div>', htmlClass));
  await page.addScriptTag({ content: menuScript });
  const menu = page.getByRole('menu', { name: 'Theme' });
  // Until Radix has placed it, the menu is off screen and not animating yet.
  await expect(menu).toBeInViewport();
  await expect(menu).toHaveCSS('opacity', '1');
  await menu.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
  });
  return menu;
}

/** Shows the toasts in a page and waits until they have slid and faded in. */
async function showToasts(page: Page, css: string, htmlClass?: Mode): Promise<Locator> {
  await page.setContent(htmlPage(css, '<div id="root"></div>', htmlClass));
  await page.addScriptTag({ content: toastsScript });
  const toasts = page.getByRole('region', { name: 'Messages' }).getByRole('listitem');
  await expect(toasts).toHaveCount(3);
  for (const each of await toasts.all()) {
    await expect(each).toHaveCSS('opacity', '1');
    await each.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
  }
  return toasts;
}

/** Renders the open dialog in a page and waits until it has faded and zoomed in. */
async function openDialog(page: Page, css: string, htmlClass?: Mode): Promise<Locator> {
  await page.setContent(htmlPage(css, '<div id="root"></div>', htmlClass));
  await page.addScriptTag({ content: dialogScript });
  const dialog = page.getByRole('alertdialog', { name: 'End the subscription?' });
  await expect(dialog).toBeVisible();
  for (const slot of ['overlay', 'content']) {
    await page.locator(`[data-slot="alert-dialog-${slot}"]`).evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
  }
  return dialog;
}

/**
 * The box and the overlay behind it leave the page together. An overlay that leaves first comes back
 * in front of the box when the dialog is opened again meanwhile, and nothing in it can be clicked.
 */
async function expectFadesAsOne(page: Page, name: string): Promise<void> {
  const [box, overlay] = await Promise.all(
    ['content', 'overlay'].map((slot) =>
      page
        .locator(`[data-slot="${name}-${slot}"]`)
        .evaluate((element) => getComputedStyle(element).animationDuration),
    ),
  );
  expect(overlay, 'how long the overlay fades').toBe(box);
}

/** Waits until everything on the page has stopped moving. */
async function still(page: Page): Promise<void> {
  await page.evaluate(async () => {
    // A cancelled one has stopped too.
    await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
  });
}

/** With a `popup` open, `region` does not apply: Radix renders it in a portal outside the landmarks. */
async function expectAxeClean(page: Page, { popup = false } = {}): Promise<void> {
  const axe = new AxeBuilder({ page });
  const results = await (popup ? axe.disableRules(['region']) : axe).analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

/** Checks the styles of a live page's parts against a theme. */
async function expectParts(
  page: Page,
  parts: readonly LivePart[],
  tokens: Tokens,
  mode: Mode,
): Promise<void> {
  for (const part of parts) {
    const element = page.locator(part.selector).first();
    if (part.focus === true) await element.focus();
    for (const expectation of part.expect) {
      await expectStyle(page, element, expectation.property, wanted(expectation, tokens, mode));
    }
  }
}

/** Checks one computed style of an element against a theme value in the page. */
async function expectStyle(
  page: Page,
  element: Locator,
  property: Expectation['property'],
  value: string,
): Promise<void> {
  await expect(element, property).toHaveCSS(property, await computed(page, property, value));
}

for (const theme of THEMES) {
  for (const mode of LIVE_MODES) {
    test(`an open menu takes its styles from ${theme.name}, in ${mode.name}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: mode.colorScheme });
      const menu = await openMenu(page, await compileCss(theme.tokens), mode.htmlClass);
      const t = mode.look === 'light' ? theme.tokens : inDark(theme.tokens);
      // An item takes the accent colours only while it is focused; the chosen one says so.
      const system = menu.getByRole('menuitemradio', { name: 'System' });
      await expect(system).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expectStyle(page, system, 'color', t.color['popover-foreground']);
      await expect(menu.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await expectParts(page, MENU_PARTS, theme.tokens, mode.look);
    });

    test(`toasts take their styles from ${theme.name} and pass axe, in ${mode.name}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: mode.colorScheme });
      const toasts = await showToasts(page, await compileCss(theme.tokens), mode.htmlClass);
      await expect(toasts.getByRole('button', { name: 'Close message' })).toHaveCount(3);
      await expectParts(page, TOAST_PARTS, theme.tokens, mode.look);
      await expectAxeClean(page);

      // One more than fit: the oldest waits unseen, and is back once another one is closed.
      await page.getByRole('button', { name: 'Show another' }).click();
      await expect(toasts).toHaveCount(4);
      const oldest = toasts.filter({ hasText: 'Invitation sent.' });
      await expect(oldest).toHaveCSS('opacity', '0');
      await expectAxeClean(page);
      const newest = toasts.filter({ hasText: 'The workspace was renamed.' });
      await expect(newest).toHaveCSS('opacity', '1');
      await newest.getByRole('button', { name: 'Close message' }).click();
      await expect(toasts).toHaveCount(3);
      await expect(oldest).toHaveCSS('opacity', '1');
    });

    test(`an open dialog takes its styles from ${theme.name}, stands in the middle and passes axe, in ${mode.name}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: mode.colorScheme });
      const dialog = await openDialog(page, await compileCss(theme.tokens), mode.htmlClass);
      // The safe answer has the focus, and the focus stays in the dialog.
      await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused();
      await expectParts(page, DIALOG_PARTS, theme.tokens, mode.look);
      await expectFadesAsOne(page, 'alert-dialog');
      const [box, size] = [await dialog.boundingBox(), page.viewportSize()];
      if (box === null || size === null) throw new Error('no box');
      expect(Math.abs(box.x + box.width / 2 - size.width / 2)).toBeLessThan(1);
      expect(Math.abs(box.y + box.height / 2 - size.height / 2)).toBeLessThan(1);
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual(
        [],
      );
    });

    test(`a form dialog takes its styles from ${theme.name}, fits a phone and passes axe, in ${mode.name}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: mode.colorScheme });
      const css = await compileCss(theme.tokens);
      await page.setContent(htmlPage(css, '<div id="root"></div>', mode.htmlClass));
      await page.addScriptTag({ content: formScript });
      const dialog = page.getByRole('dialog', { name: 'Invite a member' });
      await expect(dialog).toBeVisible();
      await still(page);
      // Typing can start at once, and the close button comes last.
      await expect(dialog.getByLabel('Email address')).toBeFocused();
      await expectParts(page, FORM_PARTS, theme.tokens, mode.look);
      await expectFadesAsOne(page, 'dialog');
      await expectAxeClean(page);
      await page.setViewportSize({ width: 320, height: 480 });
      const box = await dialog.boundingBox();
      if (box === null) throw new Error('no box');
      expect(box.x).toBeGreaterThan(0);
      expect(box.x + box.width).toBeLessThan(320);
      // Escape closes it, and the button that opened it has the focus again.
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(page.getByRole('button', { name: 'Invite member' })).toBeFocused();
      await page.keyboard.press('Enter');
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();
    });

    test(`the sidebar takes its styles from ${theme.name}, open, as icons and in a phone's sheet, and passes axe, in ${mode.name}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: mode.colorScheme });
      const css = await compileCss(theme.tokens);
      await page.setContent(htmlPage(css, '<div id="root"></div>', mode.htmlClass));
      await page.addScriptTag({ content: sidebarScript });
      const column = page.getByRole('complementary', { name: 'Sidebar' });
      const settings = column.getByRole('link', { name: 'Settings' });
      const text = settings.getByText('Settings');
      const tooltip = page.locator(TOOLTIP_PART.selector);
      await expectParts(page, SIDEBAR_PARTS, theme.tokens, mode.look);
      // The marked item has an edge, not only its colour.
      await expect(column.getByRole('link', { name: 'Home' })).toHaveCSS(
        'border-left-width',
        '2px',
      );
      await expect(text).toBeInViewport();
      await settings.hover();
      // Two frames later one would be there.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                resolve();
              });
            });
          }),
      );
      await expect(tooltip).toHaveCount(0);
      await expectAxeClean(page);

      // Icons only: narrower, and an item under the pointer or the focus says what it is.
      const width = (await column.boundingBox())?.width ?? 0;
      await page.getByRole('button', { name: 'Menu' }).click();
      await still(page);
      expect((await column.boundingBox())?.width ?? 0).toBeLessThan(width / 3);
      expect((await text.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
      await settings.hover();
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toContainText('Settings');
      await still(page);
      await expectParts(page, [TOOLTIP_PART], theme.tokens, mode.look);
      await expectAxeClean(page, { popup: true });

      // A phone: the column is gone, and the button opens the same items over the page.
      await page.setViewportSize({ width: 360, height: 740 });
      await expect(column).toBeHidden();
      const menu = page.getByRole('button', { name: 'Menu' });
      await menu.click();
      const sheet = page.getByRole('dialog', { name: 'Sidebar' });
      await expect(sheet).toBeVisible();
      await still(page);
      await expect(sheet.getByText('Settings')).toBeInViewport();
      await expectParts(page, [SHEET_PART], theme.tokens, mode.look);
      await expectAxeClean(page);
      // One Escape, also with the focus on an item: no tooltip is there to take it.
      await sheet.getByRole('link', { name: 'Settings' }).focus();
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(menu).toBeFocused();
      // Following a link closes it too.
      await menu.click();
      await sheet.getByRole('link', { name: 'Settings' }).click();
      await expect(sheet).toBeHidden();
    });

    // Radix renders the menu into a portal at the end of the body, outside the landmarks, as a
    // popup of its button; so `region` (all content in landmarks) does not apply to it.
    test(`an open menu passes the axe accessibility checks with ${theme.name}, in ${mode.name}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: mode.colorScheme });
      await openMenu(page, await compileCss(theme.tokens), mode.htmlClass);
      const results = await new AxeBuilder({ page })
        .include('[data-slot="dropdown-menu-content"]')
        .disableRules(['region'])
        .analyze();
      expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual(
        [],
      );
    });
  }
}

for (const theme of THEMES) {
  for (const mode of MODES) {
    test(`the components pass the axe accessibility checks with ${theme.name}, in ${mode.name}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: mode.colorScheme });
      await page.setContent(htmlPage(await compileCss(theme.tokens), markup, mode.htmlClass));
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual(
        [],
      );
    });
  }
}
