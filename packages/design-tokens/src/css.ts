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

/** The `@theme` block for a stylesheet that imports Tailwind CSS. */
export function themeCss(tokens: Tokens): string {
  const lines = themeVariables(tokens).map(([name, value]) => `  ${name}: ${value};`);
  return [
    '/* Generated from the theme file by @workspace/design-tokens. Do not edit. */',
    '@theme {',
    '  --*: initial;',
    ...lines,
    '}',
    '',
  ].join('\n');
}
