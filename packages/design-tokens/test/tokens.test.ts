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
    delete colors.danger;
    expect(() => parseTokens({ ...tokens, color: colors })).toThrow('color.danger');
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

describe('the generated @theme block', () => {
  it('resets Tailwind defaults, then defines every token', () => {
    const tokens = readTokens();
    const css = themeCss(tokens);
    expect(css.indexOf('--*: initial;')).toBeLessThan(css.indexOf('--color-primary'));
    expect(css).toContain(`--color-primary: ${tokens.color.primary};`);
    expect(css).toContain(`--text-base--line-height: ${tokens.text.base.lineHeight};`);
    expect(css).toContain(`--spacing: ${tokens.spacing};`);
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
