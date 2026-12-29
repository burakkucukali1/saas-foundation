import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { readTokens } from '@workspace/design-tokens';
import { describe, expect, it } from 'vitest';
import { keycloakEmailTemplates } from '../src/keycloak.ts';

const ROOT = path.join(import.meta.dirname, '..', '..', '..');
const THEME = path.join(ROOT, 'infra', 'keycloak', 'themes', 'app', 'email');
const templates = keycloakEmailTemplates(readTokens());

describe('the Keycloak email theme', () => {
  it('is committed as generated (run pnpm keycloak:theme after a change)', () => {
    for (const [file, template] of Object.entries(templates)) {
      expect(readFileSync(path.join(THEME, file), 'utf8'), file).toBe(template);
    }
  });

  it('fills every marker, and links the button to the action link', () => {
    for (const [file, template] of Object.entries(templates)) {
      expect(template, file).not.toContain('MARK');
      expect(template, file).toContain('${link}');
    }
    expect(templates['html/executeActions.ftl']).toContain('href="${link}"');
  });

  it("has every text it uses in every language of the web app, and Keycloak's subject", () => {
    const used = new Set(
      Object.values(templates).flatMap((template) =>
        [...template.matchAll(/msg\("([A-Za-z]+)"/g)].map((match) => match[1] ?? ''),
      ),
    );
    const locales = readdirSync(path.join(ROOT, 'apps', 'web', 'messages')).map((file) =>
      file.replace(/\.json$/, ''),
    );
    const files = locales.map((locale) => `messages_${locale}.properties`);
    expect(readdirSync(path.join(THEME, 'messages')).sort()).toEqual(files.sort());
    for (const file of files) {
      const keys = readFileSync(path.join(THEME, 'messages', file), 'utf8')
        .split(/\r?\n/)
        .flatMap((line) => /^([A-Za-z]+)=\S/.exec(line)?.[1] ?? []);
      // Keycloak reads the subject of executeActions by this key.
      for (const key of [...used, 'executeActionsSubject']) expect(keys, file).toContain(key);
    }
  });
});
