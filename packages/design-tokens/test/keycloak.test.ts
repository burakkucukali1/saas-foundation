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

  // The login page has one look, the light one (docs/adr/0043): the dark colours change only the app.
  it('takes the light colours only, so the dark set leaves it alone', () => {
    const tokens = readTokens();
    const darker = parseTokens({
      ...tokens,
      colorDark: { ...tokens.colorDark, primary: '#0f766e' },
    });
    expect(keycloakLoginCss(darker)).toBe(keycloakLoginCss(tokens));
    expect(keycloakLoginCss(tokens)).not.toContain(tokens.colorDark.background);
  });

  it('is committed as generated from the theme file (run pnpm keycloak:theme after a change)', () => {
    expect(readFileSync(COMMITTED, 'utf8')).toBe(keycloakLoginCss(readTokens()));
  });
});
