import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeSamples } from '../src/project/remove-sample.ts';
import { repoRoot } from '../src/project/repo-root.ts';
import {
  addPermissionMessages,
  MESSAGES_DIR,
  removePermissionMessages,
} from '../src/service/permission-messages.ts';
import { SAMPLE } from '../src/service/template.ts';

// The words of a service's permissions in the web app's messages (docs/adr/0060).

const LOCALES = ['de', 'en', 'tr'];
const files = LOCALES.map((locale) => `${MESSAGES_DIR}/${locale}.json`);
const START = {
  shell: { title: 'Fictional' },
  permissions: {
    areas: { access: 'Roles' },
    codes: { access: { roles: { read: { label: 'See roles', description: 'See them.' } } } },
  },
};
const source = `${JSON.stringify(START, null, 2)}\n`;
let root: string;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const read = (directory: string, locale: string): unknown =>
  JSON.parse(readFileSync(path.join(directory, MESSAGES_DIR, `${locale}.json`), 'utf8'));

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'permission-messages-'));
  for (const file of files) write(file, source);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the words of a generated service’s permissions', () => {
  it('are added in every language, once, and removed without a trace', () => {
    expect(addPermissionMessages(root, 'orders')).toEqual(files);
    for (const locale of LOCALES) {
      expect(read(root, locale)).toMatchObject({
        ...START,
        permissions: {
          areas: { access: 'Roles', orders: 'Orders' },
          codes: {
            orders: {
              notes: {
                read: { label: expect.any(String) as unknown },
                write: { description: expect.any(String) as unknown },
              },
            },
          },
        },
      });
    }
    expect(read(root, 'tr')).not.toEqual(read(root, 'en'));
    expect(addPermissionMessages(root, 'orders')).toEqual([]);
    expect(removePermissionMessages(root, 'orders')).toEqual(files);
    for (const file of files) expect(readFileSync(path.join(root, file), 'utf8')).toBe(source);
  });

  it('are refused for a language without words of its own, and where the messages have no place for them', () => {
    write(`${MESSAGES_DIR}/fr.json`, source);
    expect(() => addPermissionMessages(root, 'orders')).toThrow(/"fr"/);
    write(`${MESSAGES_DIR}/de.json`, '{}');
    expect(() => addPermissionMessages(root, 'orders')).toThrow(/de\.json has no "permissions"/);
  });

  it('need no web app', () => {
    rmSync(path.join(root, 'apps'), { recursive: true });
    expect(addPermissionMessages(root, 'orders')).toEqual([]);
  });

  it('go with the sample', () => {
    addPermissionMessages(root, SAMPLE.name);
    expect(removeSamples(root)).toEqual(files.map((file) => `${file} (the sample permissions)`));
    for (const file of files) expect(readFileSync(path.join(root, file), 'utf8')).toBe(source);
  });

  // Skipped in a copy whose samples were removed.
  it.skipIf(!existsSync(path.join(repoRoot, SAMPLE.location, SAMPLE.name)))(
    'are the sample’s as service:new writes them',
    () => {
      addPermissionMessages(root, SAMPLE.name);
      for (const locale of LOCALES) {
        const words = (directory: string) => {
          const messages = read(directory, locale) as typeof START;
          const { areas, codes } = messages.permissions;
          return [Reflect.get(areas, SAMPLE.name), Reflect.get(codes, SAMPLE.name)] as unknown[];
        };
        expect(words(repoRoot)).toEqual(words(root));
      }
    },
  );
});
