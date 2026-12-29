import { readFileSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { parseTokens, readTokens, type Tokens } from '@workspace/design-tokens';
import { renderToStaticMarkup } from 'react-dom/server';
import * as ui from '../src/index.ts';
import { Gallery, SPECIMENS } from './gallery.tsx';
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
  const shown = new Set(SPECIMENS.flatMap((specimen) => specimen.components));
  expect(exported.filter((name) => !shown.has(name))).toEqual([]);
});

for (const theme of THEMES) {
  test(`every component takes its styles from ${theme.name}`, async ({ page }) => {
    await page.setContent(htmlPage(await compileCss(theme.tokens), markup));
    for (const specimen of SPECIMENS) {
      const element = page
        .locator(`[data-specimen="${specimen.id}"] ${specimen.target ?? '> *'}`)
        .first();
      for (const { property, value } of specimen.expect) {
        const actual = await element.evaluate(
          (node, name) => getComputedStyle(node).getPropertyValue(name),
          property,
        );
        const wanted = await computed(page, property, value(theme.tokens));
        expect(actual, `${specimen.id} ${property}`).toBe(wanted);
      }
    }
  });
}

test('the fixture theme differs from the theme file in every value the components use', async ({
  page,
}) => {
  test.skip(swapped, 'the theme file holds the fixture in this run');
  await page.setContent(htmlPage('', ''));
  for (const specimen of SPECIMENS) {
    for (const { property, value } of specimen.expect) {
      expect(
        await computed(page, property, value(themeFile)),
        `${specimen.id} ${property} must change with the theme`,
      ).not.toBe(await computed(page, property, value(fixture)));
    }
  }
});

test('every colour of the fixture theme is distinct, so a wrong colour class shows', () => {
  const colours = Object.values(fixture.color);
  expect(new Set(colours).size).toBe(colours.length);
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
  test(`the components pass the axe accessibility checks with ${theme.name}`, async ({ page }) => {
    await page.setContent(htmlPage(await compileCss(theme.tokens), markup));
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
  });
}
