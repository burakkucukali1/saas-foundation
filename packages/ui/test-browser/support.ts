import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import tailwind from '@tailwindcss/postcss';
import { themeCss, type Tokens } from '@workspace/design-tokens';
import postcss from 'postcss';
import { build } from 'rolldown';

export const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const SOURCES = path.join(PACKAGE_ROOT, 'src');

/**
 * Compiles the stylesheet an app would build: Tailwind CSS, the theme's variables and `@theme`
 * block, the package's base styles (src/styles/globals.css), and the classes found in the component
 * sources (plus `extra`, to check a class that is not there).
 */
export async function compileCss(tokens: Tokens, extra: readonly string[] = []): Promise<string> {
  const input = [
    '@import "tailwindcss" source(none);',
    themeCss(tokens),
    '@import "./src/styles/globals.css";',
    '@source "./src";',
    '@source "./test-browser";',
    ...extra.map((candidate) => `@source inline("${candidate}");`),
  ].join('\n');
  const result = await postcss([tailwind({ base: PACKAGE_ROOT })]).process(input, {
    from: path.join(PACKAGE_ROOT, 'theme-test.css'),
  });
  return result.css;
}

/** A hash of every component source file, to show that a theme change leaves them alone. */
export function hashSources(): string {
  const hash = createHash('sha256');
  const files = readdirSync(SOURCES, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
  for (const file of files) {
    hash.update(path.relative(SOURCES, file));
    hash.update(readFileSync(file));
  }
  return hash.digest('hex');
}

/**
 * Bundles test-browser/open-menu.tsx, with React and Radix, into one script for the page: a menu's
 * content renders only in the browser (docs/adr/0047). Production React, as the app ships it.
 */
export async function bundleOpenMenu(): Promise<string> {
  const result = await build({
    input: path.join(PACKAGE_ROOT, 'test-browser/open-menu.tsx'),
    platform: 'browser',
    write: false,
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
    // Client modules start with "use client", which means nothing in one script.
    onLog: (level, log, handler) => {
      if (log.code !== 'MODULE_LEVEL_DIRECTIVE') handler(level, log);
    },
    output: { format: 'iife', name: 'openMenu' },
  });
  const [chunk, ...rest] = result.output;
  if (rest.length > 0) throw new Error('the open-menu bundle must be one script');
  return chunk.code;
}

/**
 * A page with the stylesheet and markup. `htmlClass` is the class next-themes puts on <html>
 * (`light` or `dark`); none is a page without JavaScript, which follows the system.
 */
export function page(css: string, body: string, htmlClass?: 'light' | 'dark'): string {
  const attribute = htmlClass === undefined ? '' : ` class="${htmlClass}"`;
  return `<!doctype html><html lang="en"${attribute}><head><meta charset="utf-8"><title>Components</title><style>${css}</style></head><body>${body}</body></html>`;
}
