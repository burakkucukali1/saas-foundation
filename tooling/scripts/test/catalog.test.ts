import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CATALOG_FILE,
  permissionBlock,
  updateCatalog,
  withoutServicePermissions,
  withServicePermissions,
} from '../src/service/catalog.ts';
import { repoRoot } from '../src/project/repo-root.ts';
import { SAMPLE } from '../src/service/template.ts';

const CATALOG = [
  'export const PERMISSIONS = {',
  "  'access.roles.read': 'List roles',",
  '  // sample:begin',
  "  'sample.notes.read': 'Read notes',",
  "  'sample.notes.write': 'Create notes',",
  '  // sample:end',
  '  // generated-services:end',
  '} as const;',
  '',
].join('\n');

let root: string | undefined;

afterEach(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

describe('withServicePermissions', () => {
  it('adds the service’s block before the end marker', () => {
    const updated = withServicePermissions(CATALOG, 'orders');
    expect(updated).toContain(
      `  // sample:end\n${permissionBlock('orders')}\n  // generated-services:end`,
    );
    expect(updated).toContain("'orders.notes.read': 'Read notes',");
  });

  it('leaves a catalog that has the block unchanged', () => {
    const once = withServicePermissions(CATALOG, 'orders');
    expect(withServicePermissions(once, 'orders')).toBe(once);
    expect(withServicePermissions(CATALOG, 'sample')).toBe(CATALOG);
  });

  it('refuses a catalog without exactly one end marker', () => {
    expect(() => withServicePermissions('export const PERMISSIONS = {};\n', 'orders')).toThrow(
      /generated-services:end/,
    );
    const twice = CATALOG.replace('} as const;', '  // generated-services:end\n} as const;');
    expect(() => withServicePermissions(twice, 'orders')).toThrow(/exactly once/);
  });
});

describe('withoutServicePermissions', () => {
  it('removes only that service’s block', () => {
    const both = withServicePermissions(CATALOG, 'orders');
    const updated = withoutServicePermissions(both, 'sample');
    expect(updated).not.toContain('sample.');
    expect(updated).toContain("'orders.notes.read'");
    expect(updated).toContain("'access.roles.read'");
    expect(withoutServicePermissions(updated, 'sample')).toBe(updated);
  });

  it('does not take a name for the prefix of another', () => {
    const both = withServicePermissions(CATALOG, 'samples');
    expect(withoutServicePermissions(both, 'sample')).toContain("'samples.notes.read'");
  });
});

describe('updateCatalog', () => {
  it('writes the change, and reports when there is no catalog or no change', () => {
    root = mkdtempSync(path.join(tmpdir(), 'catalog-'));
    expect(updateCatalog(root, (source) => `${source}x`)).toBe(false);
    const file = path.join(root, CATALOG_FILE);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, CATALOG);
    expect(updateCatalog(root, (source) => withServicePermissions(source, 'orders'))).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain("'orders.notes.write'");
    expect(updateCatalog(root, (source) => withServicePermissions(source, 'orders'))).toBe(false);
  });
});

describe('the real catalog', () => {
  it('holds the end marker exactly once', () => {
    const source = readFileSync(path.join(repoRoot, CATALOG_FILE), 'utf8');
    expect(() => withServicePermissions(source, 'orders')).not.toThrow();
  });

  // Skipped in a copy whose samples were removed (project:remove-sample removes the block too).
  it.skipIf(!existsSync(path.join(repoRoot, SAMPLE.location, SAMPLE.name)))(
    'holds the sample’s block exactly as service:new writes it',
    () => {
      const source = readFileSync(path.join(repoRoot, CATALOG_FILE), 'utf8');
      expect(source).toContain(`${permissionBlock('sample')}\n`);
    },
  );

  it('matches the permissions the template’s operations use', () => {
    const operations = readFileSync(
      path.join(repoRoot, 'tooling/service-template/src/presentation/http/operations.ts'),
      'utf8',
    );
    const used = [...operations.matchAll(/permission: '(__name__\.[a-z.-]+)'/g)].map((m) => m[1]);
    const declared = [...permissionBlock('__name__').matchAll(/'(__name__\.[a-z.-]+)'/g)].map(
      (m) => m[1],
    );
    expect(new Set(used)).toEqual(new Set(declared));
  });
});
