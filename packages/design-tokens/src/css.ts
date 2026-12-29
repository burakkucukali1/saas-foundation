import type { Tokens } from './tokens.ts';

// Turns a theme into Tailwind CSS v4's `@theme` block. `--*: initial` removes Tailwind's own
// defaults first, so a class can only use a value from the theme file: `bg-primary` exists,
// `bg-blue-500` does not.

/** The theme's CSS variables, by name, in the order they are written. */
export function themeVariables(tokens: Tokens): [name: string, value: string][] {
  return [
    ...Object.entries(tokens.color).map(([name, value]): [string, string] => [
      `--color-${name}`,
      value,
    ]),
    ...Object.entries(tokens.radius).map(([name, value]): [string, string] => [
      `--radius-${name}`,
      value,
    ]),
    ['--spacing', tokens.spacing],
    ...Object.entries(tokens.font).map(([name, value]): [string, string] => [
      `--font-${name}`,
      value,
    ]),
    ...Object.entries(tokens.fontWeight).map(([name, value]): [string, string] => [
      `--font-weight-${name}`,
      value,
    ]),
    ...Object.entries(tokens.text).flatMap(([name, value]): [string, string][] => [
      [`--text-${name}`, value.size],
      [`--text-${name}--line-height`, value.lineHeight],
    ]),
    ...Object.entries(tokens.container).map(([name, value]): [string, string] => [
      `--container-${name}`,
      value,
    ]),
    ...Object.entries(tokens.breakpoint).map(([name, value]): [string, string] => [
      `--breakpoint-${name}`,
      value,
    ]),
  ];
}

/**
 * shadcn/ui's colour variables (docs/adr/0041): `--primary: #1d4ed8`, the names its components and
 * their CSS read, for one colour set of the theme file: the light one on `:root`, the dark one on
 * `.dark` (docs/adr/0043) and on a dark system's root without `.light` (docs/adr/0046).
 */
export function colorVariables(colors: Tokens['color']): [name: string, value: string][] {
  return Object.entries(colors).map(([name, value]): [string, string] => [`--${name}`, value]);
}

/**
 * The selector that is dark when the system is, unless the page chose light (docs/adr/0046):
 * without JavaScript `<html>` has no class, so it follows the system; with it, next-themes sets
 * `light` or `dark`. packages/ui/src/styles/globals.css's `dark` variant uses the same selector, so
 * shadcn's `dark:` classes follow the same rule; change both together.
 */
const SYSTEM_DARK_ROOT = ':root:not(.light)';

/**
 * The stylesheet block for a stylesheet that imports Tailwind CSS, as shadcn/ui lays it out for
 * Tailwind CSS v4: the light colours as variables on `:root`, the dark ones on `.dark` (set on
 * `<html>`, docs/adr/0043) and, on a dark system, on a root without `.light` (docs/adr/0046), then
 * `@theme inline`, which makes each a class (`bg-primary` is `var(--primary)`, so it follows the
 * dark set) and holds the other tokens as they are. `color-scheme` goes with each set, so the
 * browser's own controls and scrollbars match.
 */
export function themeCss(tokens: Tokens): string {
  const colors = colorVariables(tokens.color).map(([name, value]) => `  ${name}: ${value};`);
  const dark = colorVariables(tokens.colorDark).map(([name, value]) => `  ${name}: ${value};`);
  const theme = themeVariables(tokens).map(([name, value]) =>
    name.startsWith('--color-')
      ? `  ${name}: var(--${name.slice('--color-'.length)});`
      : `  ${name}: ${value};`,
  );
  return [
    '/* Generated from the theme file by @workspace/design-tokens. Do not edit. */',
    ':root {',
    ...colors,
    '  color-scheme: light;',
    '}',
    '',
    '.dark {',
    ...dark,
    '  color-scheme: dark;',
    '}',
    '',
    '@media (prefers-color-scheme: dark) {',
    `  ${SYSTEM_DARK_ROOT} {`,
    ...dark.map((line) => `  ${line}`),
    '    color-scheme: dark;',
    '  }',
    '}',
    '',
    '@theme inline {',
    '  --*: initial;',
    ...theme,
    '}',
    '',
  ].join('\n');
}
