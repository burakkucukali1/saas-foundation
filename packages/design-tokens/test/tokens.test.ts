import { describe, expect, it } from 'vitest';
import { parseTokens, readTokens, themeCss, themeVariables } from '../src/index.ts';

describe('the theme file', () => {
  it('parses the default theme', () => {
    expect(readTokens().color.primary).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('refuses an unknown key, a missing key and a value that is not a token', () => {
    const tokens = readTokens();
    expect(() => parseTokens({ ...tokens, shadow: {} })).toThrow('(root)');
    const colors: Partial<typeof tokens.color> = { ...tokens.color };
    delete colors.destructive;
    expect(() => parseTokens({ ...tokens, color: colors })).toThrow('color.destructive');
    const dark: Partial<typeof tokens.colorDark> = { ...tokens.colorDark };
    delete dark.ring;
    expect(() => parseTokens({ ...tokens, colorDark: dark })).toThrow('colorDark.ring');
    expect(() =>
      parseTokens({ ...tokens, colorDark: { ...tokens.colorDark, primary: 'blue' } }),
    ).toThrow('colorDark.primary');
    expect(() =>
      parseTokens({ ...tokens, color: { ...tokens.color, primary: 'red; } body { color: red' } }),
    ).toThrow('color.primary');
    expect(() => parseTokens({ ...tokens, radius: { ...tokens.radius, md: '6px' } })).toThrow(
      'radius.md',
    );
    expect(() =>
      parseTokens({ ...tokens, font: { ...tokens.font, sans: 'serif; } * { x: y' } }),
    ).toThrow('font.sans');
    // Spaces only: a line break or tab has no place in a font list.
    for (const mono of ['ui-monospace,\nmonospace', 'ui-monospace,\tmonospace']) {
      expect(() => parseTokens({ ...tokens, font: { ...tokens.font, mono } })).toThrow('font.mono');
    }
  });
});

describe('the generated theme stylesheet', () => {
  it("sets shadcn/ui's colour variables on :root from the theme file", () => {
    const tokens = readTokens();
    const css = themeCss(tokens);
    const root = css.slice(css.indexOf(':root {'), css.indexOf('}'));
    for (const [name, value] of Object.entries(tokens.color)) {
      expect(root).toContain(`  --${name}: ${value};`);
    }
  });

  it('sets the dark colours on .dark, after :root, with the same names', () => {
    const tokens = readTokens();
    const css = themeCss(tokens);
    const start = css.indexOf('.dark {');
    expect(start).toBeGreaterThan(css.indexOf(':root {'));
    const dark = css.slice(start, css.indexOf('}', start));
    for (const [name, value] of Object.entries(tokens.colorDark)) {
      expect(dark).toContain(`  --${name}: ${value};`);
    }
    expect(dark.match(/--[\w-]+:/g)).toHaveLength(Object.keys(tokens.color).length);
    expect(dark).toContain('color-scheme: dark;');
  });

  // Without JavaScript nothing sets a class: a dark system gets the whole dark set, and a page that
  // chose light (`.light`, set by next-themes) keeps the light one (docs/adr/0046).
  it('sets the dark colours on a root without .light when the system is dark', () => {
    const tokens = readTokens();
    const css = themeCss(tokens);
    const start = css.indexOf('@media (prefers-color-scheme: dark) {');
    expect(start).toBeGreaterThan(css.indexOf('.dark {'));
    const block = css.slice(start, css.indexOf('}', start));
    expect(block).toContain(':root:not(.light) {');
    for (const [name, value] of Object.entries(tokens.colorDark)) {
      expect(block).toContain(`    --${name}: ${value};`);
    }
    expect(block.match(/--[\w-]+:/g)).toHaveLength(Object.keys(tokens.color).length);
    expect(block).toContain('color-scheme: dark;');
    expect(css.slice(0, css.indexOf('}'))).toContain('color-scheme: light;');
  });

  it('resets Tailwind defaults, then makes a class of every token', () => {
    const tokens = readTokens();
    const css = themeCss(tokens);
    const theme = css.slice(css.indexOf('@theme inline {'));
    expect(theme.indexOf('--*: initial;')).toBeLessThan(theme.indexOf('--color-primary'));
    // Colours point at their variable, so a later block can change them; the rest are values.
    expect(theme).toContain('--color-primary: var(--primary);');
    expect(theme).toContain('--color-destructive-foreground: var(--destructive-foreground);');
    expect(theme).toContain(`--text-base--line-height: ${tokens.text.base.lineHeight};`);
    expect(theme).toContain(`--spacing: ${tokens.spacing};`);
    expect(theme).not.toContain(tokens.color.primary);
    // The dark values live in the dark blocks only: the classes reach them through the variables.
    for (const value of Object.values(tokens.colorDark)) expect(theme).not.toContain(value);
  });

  // The dark colours are values of the same variables, so they add none of their own.
  it('has one variable per value of the theme file, besides the dark colours', () => {
    const tokens = readTokens();
    const leaves = (value: unknown): number =>
      typeof value === 'string'
        ? 1
        : Object.values(value as object).reduce<number>((sum, item) => sum + leaves(item), 0);
    const names = themeVariables(tokens).map(([name]) => name);
    expect(names).toHaveLength(leaves(tokens) - leaves(tokens.colorDark));
    expect(new Set(names).size).toBe(names.length);
  });
});
