import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LOCALES as CONTRACT_LOCALES, PERMISSION_KEYS } from '@workspace/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DEFAULT_LOCALE, LOCALES } from '../src/i18n/locales.ts';

// People read names of permissions, never codes (docs/adr/0060): every code of the catalog has a
// label and a description in every language, and every area a name.

const words = z.strictObject({ label: z.string().min(1), description: z.string().min(1) });
const messagesSchema = z.object({
  permissions: z.object({
    areas: z.record(z.string(), z.string().min(1)),
    codes: z.record(z.string(), z.record(z.string(), z.record(z.string(), words))),
  }),
});

const permissionsOf = (locale: string) =>
  messagesSchema.parse(
    JSON.parse(
      readFileSync(path.join(import.meta.dirname, '..', 'messages', `${locale}.json`), 'utf8'),
    ),
  ).permissions;

describe.each(LOCALES)('the words of the permissions in %s', (locale) => {
  const { areas, codes } = permissionsOf(locale);
  const described = Object.entries(codes).flatMap(([service, resources]) =>
    Object.entries(resources).flatMap(([resource, actions]) =>
      Object.entries(actions).map(([action, each]) => ({
        code: `${service}.${resource}.${action}`,
        ...each,
      })),
    ),
  );

  it('exist for every permission of the catalog, and for nothing else', () => {
    expect(described.map((each) => each.code).sort()).toEqual([...PERMISSION_KEYS].sort());
    const services = new Set(PERMISSION_KEYS.map((key) => key.split('.')[0]));
    expect(Object.keys(areas).sort()).toEqual([...services].sort());
  });

  it('tell the permissions apart, and are no codes', () => {
    // Within an area, as the form shows them: two generated services have the same words.
    const inArea = described.map(({ code, label }) => `${code.split('.')[0] ?? ''}: ${label}`);
    expect(new Set(inArea).size).toBe(described.length);
    for (const { label, description } of described) {
      expect(`${label} ${description}`).not.toMatch(/[a-z]+\.[a-z-]+\.[a-z]+/);
    }
  });

  it('are in that language', () => {
    if (locale === DEFAULT_LOCALE) return;
    const english = permissionsOf(DEFAULT_LOCALE);
    for (const { code, label, description } of described) {
      const [service = '', resource = '', action = ''] = code.split('.');
      const same = english.codes[service]?.[resource]?.[action];
      expect(label, code).not.toBe(same?.label);
      expect(description, code).not.toBe(same?.description);
    }
  });
});

describe('the languages of a role’s names', () => {
  it('are those of the app, in the services too', () => {
    expect(LOCALES).toEqual(CONTRACT_LOCALES);
  });
});
