import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeSamples, SAMPLE_PATHS } from '../src/project/remove-sample.ts';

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

  it('lists only paths under examples/', () => {
    expect(SAMPLE_PATHS.every((relative) => relative.startsWith('examples/'))).toBe(true);
  });
});
