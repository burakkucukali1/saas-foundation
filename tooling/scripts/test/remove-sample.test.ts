import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  removeSamples,
  SAMPLE_BLOCK_FILES,
  SAMPLE_PATHS,
  SAMPLE_PERMISSIONS,
  withoutSampleBlocks,
} from '../src/project/remove-sample.ts';
import { CATALOG_FILE, permissionBlock } from '../src/service/catalog.ts';
import { linkTemplateModules, TEMPLATE_MODULES } from '../src/service/template-link.ts';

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

describe('withoutSampleBlocks', () => {
  it('deletes each block with its markers, and keeps every other line', () => {
    const text = [
      'A=1',
      '# >>> sample: deleted by remove-sample',
      'SAMPLE_APP_PASSWORD=__GENERATE__',
      '# <<< sample',
      'B=2',
      '      # >>> sample: indented, as in YAML',
      '      EXTRA_SERVICES: sample',
      '      # <<< sample',
      '      C: 3',
      '  // >>> sample: in TypeScript',
      '  SAMPLE_PORT: 402,',
      '  // <<< sample',
      "  const note = 'a >>> sample: marker that is not a comment stays';",
      '',
    ].join('\n');
    expect(withoutSampleBlocks(text)).toBe(
      [
        'A=1',
        'B=2',
        '      C: 3',
        "  const note = 'a >>> sample: marker that is not a comment stays';",
        '',
      ].join('\n'),
    );
  });

  it('refuses a block that is never closed, rather than deleting the rest of the file', () => {
    expect(() => withoutSampleBlocks('A=1\n# >>> sample: open\nB=2\n')).toThrow('not closed');
  });

  it('leaves no mention of the sample outside its blocks in the files it edits', () => {
    const repo = path.resolve(import.meta.dirname, '../../..');
    for (const relative of SAMPLE_BLOCK_FILES) {
      const text = readFileSync(path.join(repo, relative), 'utf8');
      const left = withoutSampleBlocks(text);
      expect(left, relative).not.toMatch(/sample/i);
    }
  });
});

describe('removeSamples', () => {
  it('removes the sample blocks from the files that hold them', () => {
    write('examples/sample/src/main.ts');
    const file = path.join(root, '.env.example');
    writeFileSync(file, 'A=1\n# >>> sample: x\nSAMPLE_APP_PASSWORD=__GENERATE__\n# <<< sample\n');
    expect(removeSamples(root)).toEqual([
      'examples/sample',
      'examples',
      '.env.example (the sample blocks)',
    ]);
    expect(readFileSync(file, 'utf8')).toBe('A=1\n');
    expect(removeSamples(root)).toEqual([]);
  });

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

  it("removes the template's editor link to the sample's dependencies, which would point nowhere", () => {
    write('examples/sample/node_modules/zod/index.js');
    write('tooling/service-template/src/main.ts');
    expect(linkTemplateModules(root)).toBe('created');
    expect(removeSamples(root)).toEqual([
      'examples/sample',
      'examples',
      `${TEMPLATE_MODULES} (link)`,
    ]);
    expect(existsSync(path.join(root, TEMPLATE_MODULES))).toBe(false);
    expect(existsSync(path.join(root, 'tooling/service-template/src/main.ts'))).toBe(true);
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
