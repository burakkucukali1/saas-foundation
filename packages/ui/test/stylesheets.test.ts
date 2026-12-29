import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The theme file is the only source of values (docs/adr/0041). ESLint does not read CSS, and
// `shadcn add` writes a registry item's `cssVars` into src/styles/globals.css as literal colours in
// `:root` and `.dark` blocks. Such values must become tokens in tokens.json instead.

const SRC = path.join(import.meta.dirname, '..', 'src');

function stylesheets(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return stylesheets(full);
    return entry.name.endsWith('.css') ? [full] : [];
  });
}

/** CSS without its comments, which may name variables and blocks. */
function rules(file: string): string {
  return readFileSync(file, 'utf8').replaceAll(/\/\*[\s\S]*?\*\//g, '');
}

describe("the package's stylesheets", () => {
  const files = stylesheets(SRC);

  it('exist (the base layer)', () => {
    expect(files.map((file) => path.relative(SRC, file).replaceAll('\\', '/'))).toContain(
      'styles/globals.css',
    );
  });

  it.each(files)('hold no literal colours or lengths: %s', (file) => {
    const css = rules(file);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/);
    expect(css).not.toMatch(/\d(?:px|rem|em|vh|vw)\b/);
  });

  it.each(files)('declare no variables of their own: %s', (file) => {
    const css = rules(file);
    // `:root` may appear in a selector (the `dark` variant's), not as a block of its own.
    expect(css).not.toMatch(/:root\s*\{|\.dark\s*\{|@theme/);
    expect(css).not.toMatch(/--[\w-]+\s*:/);
  });
});
