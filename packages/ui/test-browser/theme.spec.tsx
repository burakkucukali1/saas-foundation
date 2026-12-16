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
// file, so swapping only that file restyles all of them, and no component file changes.

const THEMES: readonly { name: string; tokens: Tokens }[] = [
  { name: 'the default theme', tokens: readTokens() },
  {
    name: 'a fixture theme',
    tokens: parseTokens(
      JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'test-browser/fixture-theme.json'), 'utf8')),
    ),
  },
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
      const element = page.locator(`[data-specimen="${specimen.id}"] > *`).first();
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

test('the two themes differ in every value the components use', async ({ page }) => {
  await page.setContent(htmlPage('', ''));
  const [first, second] = THEMES;
  if (first === undefined || second === undefined) throw new Error('two themes expected');
  for (const specimen of SPECIMENS) {
    for (const { property, value } of specimen.expect) {
      expect(
        await computed(page, property, value(first.tokens)),
        `${specimen.id} ${property} must change with the theme`,
      ).not.toBe(await computed(page, property, value(second.tokens)));
    }
  }
});

test('no component file changed between the theme runs, and the markup is the same', () => {
  expect(hashSources()).toBe(sourcesBefore);
  expect(renderToStaticMarkup(<Gallery />)).toBe(markup);
});

test("Tailwind's default palette and spacing scale are gone: only tokens exist", async () => {
  const css = await compileCss(readTokens(), ['bg-blue-500', 'text-white', 'shadow-lg']);
  expect(css).not.toContain('.bg-blue-500');
  expect(css).not.toContain('.text-white');
  expect(css).not.toMatch(/--color-(?:blue|red|white|black)/);
  expect(css).toContain('.bg-primary');
});

test('the components pass the axe accessibility checks with the default theme', async ({
  page,
}) => {
  const [defaults] = THEMES;
  if (defaults === undefined) throw new Error('no default theme');
  await page.setContent(htmlPage(await compileCss(defaults.tokens), markup));
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
});
