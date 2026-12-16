import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeSamples, SAMPLE_PATHS, SAMPLE_PERMISSIONS } from '../src/project/remove-sample.ts';
import { CATALOG_FILE, permissionBlock } from '../src/service/catalog.ts';

let root: string;

function write(relative: string): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, 'fictional\n');
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'remove-sample-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('removeSamples', () => {
  it('removes the sample service and its emptied parent folder, and keeps everything else', () => {
    write('examples/sample/src/main.ts');
    write('tooling/service-template/src/main.ts');
    write('services/tenancy/src/main.ts');
    expect(removeSamples(root)).toEqual(['examples/sample', 'examples']);
    expect(existsSync(path.join(root, 'examples'))).toBe(false);
    expect(existsSync(path.join(root, 'tooling/service-template/src/main.ts'))).toBe(true);
    expect(existsSync(path.join(root, 'services/tenancy/src/main.ts'))).toBe(true);
  });

  it('keeps a parent folder that holds other examples', () => {
    write('examples/sample/src/main.ts');
    write('examples/other/README.md');
    expect(removeSamples(root)).toEqual(['examples/sample']);
    expect(existsSync(path.join(root, 'examples/other/README.md'))).toBe(true);
  });

  it('removes nothing the second time', () => {
    write('examples/sample/src/main.ts');
    removeSamples(root);
    expect(removeSamples(root)).toEqual([]);
  });

  it('removes the sample’s permissions from the catalog, and keeps the others', () => {
    const catalog = path.join(root, CATALOG_FILE);
    mkdirSync(path.dirname(catalog), { recursive: true });
    writeFileSync(
      catalog,
      `export const PERMISSIONS = {\n  'access.roles.read': 'List roles',\n${permissionBlock('sample')}\n  // generated-services:end\n};\n`,
    );
    expect(removeSamples(root)).toEqual([SAMPLE_PERMISSIONS]);
    const left = readFileSync(catalog, 'utf8');
    expect(left).not.toContain('sample');
    expect(left).toContain("'access.roles.read'");
    expect(left).toContain('// generated-services:end');
    expect(removeSamples(root)).toEqual([]);
  });

  it('lists only paths under examples/', () => {
    expect(SAMPLE_PATHS.every((relative) => relative.startsWith('examples/'))).toBe(true);
  });
});
