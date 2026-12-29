import { readFileSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { parseTokens, readTokens, type Tokens } from '@workspace/design-tokens';
import { renderToStaticMarkup } from 'react-dom/server';
import * as ui from '../src/index.ts';
import { Gallery, inDark, SHOWN_IN_THE_APP, SPECIMENS, type Expectation } from './gallery.tsx';
import { compileCss, hashSources, page as htmlPage, PACKAGE_ROOT } from './support.ts';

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
  const shown = new Set([
    ...SPECIMENS.flatMap((specimen) => specimen.components),
    ...SHOWN_IN_THE_APP,
  ]);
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
    for (const specimen of SPECIMENS) {
      for (const expectation of specimen.expect) {
        expect(
          await computed(page, expectation.property, wanted(expectation, themeFile, mode)),
          `${specimen.id} ${expectation.property} must change with the theme in ${mode} mode`,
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
