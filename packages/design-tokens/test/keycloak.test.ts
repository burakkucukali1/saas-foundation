import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseTokens, readTokens, themeVariables } from '../src/index.ts';
import { keycloakLoginCss } from '../src/keycloak.ts';

const COMMITTED = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'infra',
  'keycloak',
  'themes',
  'app',
  'login',
  'resources',
  'css',
  'app.css',
);

describe('the Keycloak login stylesheet', () => {
  it('defines every variable of the theme file', () => {
    const tokens = readTokens();
    const css = keycloakLoginCss(tokens);
    for (const [name, value] of themeVariables(tokens)) {
      expect(css).toContain(`  ${name}: ${value};`);
    }
  });

  it('refers only to variables it defines itself', () => {
    const css = keycloakLoginCss(readTokens());
    const defined = new Set([...css.matchAll(/^\s*(--[\w-]+):/gm)].map((match) => match[1]));
    const used = [...css.matchAll(/var\((--[\w-]+)\)/g)].map((match) => match[1]);
    expect(used.filter((name) => !defined.has(name))).toEqual([]);
  });

  it('follows a change to the theme file', () => {
    const tokens = readTokens();
    const changed = parseTokens({ ...tokens, color: { ...tokens.color, primary: '#0f766e' } });
    expect(keycloakLoginCss(changed)).toContain('--color-primary: #0f766e;');
    expect(keycloakLoginCss(changed)).not.toContain(`--color-primary: ${tokens.color.primary};`);
  });

  // The login page follows the system (docs/adr/0046): the app's stored choice is out of its reach.
  it('takes the dark colours on a dark system, for every colour, with the same names', () => {
    const tokens = readTokens();
    const css = keycloakLoginCss(tokens);
    const start = css.indexOf('@media (prefers-color-scheme: dark) {');
    expect(start).toBeGreaterThan(css.indexOf(':root {'));
    const block = css.slice(start, css.indexOf('}', start));
    for (const [name, value] of Object.entries(tokens.colorDark)) {
      expect(block).toContain(`    --color-${name}: ${value};`);
    }
    expect(block.match(/--[\w-]+:/g)).toHaveLength(Object.keys(tokens.color).length);
    expect(block).toContain('color-scheme: dark;');
  });

  it('follows a change to the dark colours, on a dark system only', () => {
    const tokens = readTokens();
    const darker = parseTokens({
      ...tokens,
      colorDark: { ...tokens.colorDark, primary: '#0f766e' },
    });
    const css = keycloakLoginCss(darker);
    const dark = css.slice(css.indexOf('@media (prefers-color-scheme: dark) {'));
    expect(dark).toContain('--color-primary: #0f766e;');
    const light = css.slice(0, css.indexOf('@media'));
    expect(light).toContain(`--color-primary: ${tokens.color.primary};`);
    expect(light).not.toContain('#0f766e');
  });

  it('is committed as generated from the theme file (run pnpm keycloak:theme after a change)', () => {
    expect(readFileSync(COMMITTED, 'utf8')).toBe(keycloakLoginCss(readTokens()));
  });
});
