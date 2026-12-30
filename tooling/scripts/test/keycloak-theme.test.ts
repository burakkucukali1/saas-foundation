// Static checks of the Keycloak login theme (docs/adr/0026): these hold without Docker, so they
// run in `pnpm verify`. The integration tests of apps/web show the theme on a real Keycloak.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { readRealmLookFile } from '../src/infra/keycloak-realm.ts';
import { readConfig } from '../src/project/names.ts';

const ROOT = path.join(import.meta.dirname, '..', '..', '..');
const THEMES = path.join(ROOT, 'infra', 'keycloak', 'themes');

/** A Java properties file's keys and values (no line continuations: the theme uses none). */
function properties(file: string): Map<string, string> {
  const entries = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !/^\s*[#!]/.test(line))
    .map((line): [string, string] => {
      const index = line.indexOf('=');
      expect(index, `no key=value: ${line}`).toBeGreaterThan(0);
      return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
    });
  return new Map(entries);
}

const realm = readRealmLookFile(ROOT, readConfig(ROOT).name);
const theme = path.join(THEMES, realm.loginTheme, 'login');
const webLocales = readdirSync(path.join(ROOT, 'apps', 'web', 'messages'))
  .filter((file) => file.endsWith('.json'))
  .map((file) => file.replace(/\.json$/, ''))
  .sort();

describe('the login theme', () => {
  it('is the realm login theme, and the local Keycloak mounts it', () => {
    expect(existsSync(path.join(theme, 'theme.properties'))).toBe(true);
    const compose = parse(readFileSync(path.join(ROOT, 'infra', 'compose.yaml'), 'utf8'), {
      merge: true,
    }) as { services: { keycloak: { volumes: string[] } } };
    expect(compose.services.keycloak.volumes).toContain(
      './keycloak/themes:/opt/keycloak/themes:ro',
    );
  });

  it("extends Keycloak's theme and adds its own stylesheet after the parent's", () => {
    const props = properties(path.join(theme, 'theme.properties'));
    expect(props.get('parent')).toBe('keycloak.v2');
    expect(props.get('styles')?.split(/\s+/)).toEqual(['css/styles.css', 'css/app.css']);
    expect(props.get('scripts')).toBe('js/login.js');
    for (const file of ['css/app.css', 'img/logo.svg', 'js/login.js']) {
      expect(existsSync(path.join(theme, 'resources', file))).toBe(true);
    }
  });

  it("offers the web app's languages, in the theme and in the realm", () => {
    const props = properties(path.join(theme, 'theme.properties'));
    expect(props.get('locales')?.split(',').sort()).toEqual(webLocales);
    expect(realm.internationalizationEnabled).toBe(true);
    expect([...realm.supportedLocales].sort()).toEqual(webLocales);
    expect(webLocales).toContain(realm.defaultLocale);
  });

  it('has a text of its own for every name its templates give one, and loads nothing from elsewhere', () => {
    const own = properties(path.join(theme, 'messages', 'messages_en.properties'));
    const templates = readdirSync(theme).filter((file) => file.endsWith('.ftl'));
    expect(templates).toEqual([
      'login-config-totp.ftl',
      'login-recovery-authn-code-config.ftl',
      'select-authenticator.ftl',
    ]);
    let found = 0;
    for (const file of templates) {
      const template = readFileSync(path.join(theme, file), 'utf8');
      const names = [...template.matchAll(/(?:msg\(|label=)"(app[A-Za-z]+)"/g)].map(
        ([, name]) => name,
      );
      found += names.length;
      for (const name of names) expect(own.has(name ?? ''), `${file}: ${String(name)}`).toBe(true);
      // No script in the page, and none of its handlers: js/login.js holds it all.
      expect(template, file).not.toMatch(/<script|\son[a-z]+=|https?:/);
    }
    expect(found).toBeGreaterThan(5);
  });

  it('has every text in every language, none of them empty', () => {
    const keys = webLocales.map((locale) => {
      const messages = properties(path.join(theme, 'messages', `messages_${locale}.properties`));
      for (const [key, value] of messages) expect(value, `${locale}: ${key}`).not.toBe('');
      return [...messages.keys()].sort();
    });
    expect(keys[0]?.length).toBeGreaterThan(0);
    for (const other of keys.slice(1)) expect(other).toEqual(keys[0]);
  });
});
