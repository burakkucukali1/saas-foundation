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
    expect(() =>
      parseTokens({ ...tokens, color: { ...tokens.color, primary: 'red; } body { color: red' } }),
    ).toThrow('color.primary');
    expect(() => parseTokens({ ...tokens, radius: { ...tokens.radius, md: '6px' } })).toThrow(
      'radius.md',
    );
    expect(() =>
      parseTokens({ ...tokens, font: { ...tokens.font, sans: 'serif; } * { x: y' } }),
    ).toThrow('font.sans');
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
  });

  it('has one variable per value of the theme file', () => {
    const tokens = readTokens();
    const leaves = (value: unknown): number =>
      typeof value === 'string'
        ? 1
        : Object.values(value as object).reduce<number>((sum, item) => sum + leaves(item), 0);
    const names = themeVariables(tokens).map(([name]) => name);
    expect(names).toHaveLength(leaves(tokens));
    expect(new Set(names).size).toBe(names.length);
  });
});
