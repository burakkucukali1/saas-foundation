import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkNames } from '../src/project/check-names.ts';
import { applyRename, findLeftovers, readConfig, validateConfig } from '../src/project/names.ts';

let root: string;

function write(relative: string, content: unknown): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`,
  );
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'names-test-'));
  write('project.config.json', { $comment: 'keep me', name: 'old-product', scope: '@old' });
  write('package.json', { name: 'old-product', private: true });
  write('pnpm-workspace.yaml', 'packages:\n  - tooling/*\n');
  write('tooling/a/package.json', { name: '@old/a', devDependencies: { '@old/b': 'workspace:*' } });
  write('tooling/b/package.json', { name: '@old/b' });
  write(
    'tooling/a/src/index.ts',
    "import { b } from '@old/b';\n// old-product, not old-productive\n",
  );
  write('docs/adr/0001-history.md', 'Decided in old-product with @old/a.\n');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('rename path dependencies', () => {
  it('names.ts and init-cli.ts import only Node built-ins and local files (init runs before install)', () => {
    for (const file of ['names.ts', 'init-cli.ts', 'repo-root.ts']) {
      const source = readFileSync(
        path.join(import.meta.dirname, '..', 'src', 'project', file),
        'utf8',
      );
      const specifiers = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1] ?? '');
      expect(specifiers.filter((s) => !s.startsWith('node:') && !s.startsWith('./'))).toEqual([]);
    }
  });
});

describe('validateConfig', () => {
  it('accepts kebab-case names and scopes', () => {
    expect(validateConfig({ name: 'my-erp', scope: '@my-erp' })).toEqual({
      name: 'my-erp',
      scope: '@my-erp',
    });
  });

  it.each([
    { name: 'My Product', scope: '@x' },
    { name: 'ok', scope: 'no-at' },
    { name: '-bad', scope: '@x' },
  ])('rejects %j', (value) => {
    expect(() => validateConfig(value)).toThrow();
  });
});

describe('checkNames', () => {
  it('passes for a consistent repository', () => {
    expect(checkNames(root)).toEqual([]);
  });

  it('reports a package outside the configured scope', () => {
    write('tooling/b/package.json', { name: '@other/b' });
    expect(checkNames(root).join('\n')).toContain('tooling/b');
  });

  it('reports a root name mismatch', () => {
    write('package.json', { name: 'something-else' });
    expect(checkNames(root).join('\n')).toContain('root package.json');
  });
});

describe('applyRename', () => {
  it('renames scope and name everywhere except history, and keeps other config fields', () => {
    const from = readConfig(root);
    applyRename(root, from, { name: 'new-product', scope: '@new' });

    expect(readConfig(root)).toEqual({ name: 'new-product', scope: '@new' });
    expect(JSON.parse(readFileSync(path.join(root, 'project.config.json'), 'utf8'))).toHaveProperty(
      '$comment',
      'keep me',
    );
    expect(readFileSync(path.join(root, 'tooling/a/src/index.ts'), 'utf8')).toBe(
      "import { b } from '@new/b';\n// new-product, not old-productive\n",
    );
    expect(readFileSync(path.join(root, 'docs/adr/0001-history.md'), 'utf8')).toContain(
      'old-product',
    );
    expect(checkNames(root)).toEqual([]);
    expect(findLeftovers(root, from)).toEqual([]);
  });

  it('findLeftovers reports files still using old names', () => {
    expect(findLeftovers(root, readConfig(root))).toContain('tooling/a/src/index.ts');
  });
});
