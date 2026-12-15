import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkNames, redisCommand, redisKeyPatternProblems } from '../src/project/check-names.ts';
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
  write('project.config.json', {
    $comment: 'keep me',
    name: 'old-product',
    scope: '@old',
    portBase: 15000,
  });
  write('package.json', { name: 'old-product', private: true });
  write('pnpm-workspace.yaml', 'packages:\n  - tooling/*\n');
  write('tooling/a/package.json', { name: '@old/a', devDependencies: { '@old/b': 'workspace:*' } });
  write('tooling/b/package.json', { name: '@old/b' });
  write(
    'tooling/a/src/index.ts',
    "import { b } from '@old/b';\n// old-product, not old-productive\n",
  );
  write('docs/adr/0001-history.md', 'Decided in old-product with @old/a.\n');
  write('infra/keycloak/realms/old-product-realm.json', {
    realm: 'old-product',
    displayName: 'old-product (local)',
  });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('rename path dependencies', () => {
  it('the rename path imports only Node built-ins and local files (init runs before install)', () => {
    for (const file of [
      'project/names.ts',
      'project/init-cli.ts',
      'project/repo-root.ts',
      'infra/ports.ts',
    ]) {
      const source = readFileSync(path.join(import.meta.dirname, '..', 'src', file), 'utf8');
      const specifiers = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1] ?? '');
      expect(
        specifiers.filter(
          (s) => !s.startsWith('node:') && !s.startsWith('./') && !s.startsWith('../'),
        ),
      ).toEqual([]);
    }
  });
});

describe('validateConfig', () => {
  it('accepts kebab-case names and scopes', () => {
    const config = { name: 'my-product', scope: '@my-product', portBase: 20000 };
    expect(validateConfig(config)).toEqual(config);
  });

  it.each([
    { name: 'My Product', scope: '@x', portBase: 15000 },
    { name: 'ok', scope: 'no-at', portBase: 15000 },
    { name: '-bad', scope: '@x', portBase: 15000 },
    { name: 'ok', scope: '@x' },
    { name: 'ok', scope: '@x', portBase: 80 },
    { name: 'ok', scope: '@x', portBase: '15000' },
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

  it('reports a Keycloak realm not named after the project', () => {
    write('infra/keycloak/realms/old-product-realm.json', { realm: 'other' });
    expect(checkNames(root).join('\n')).toContain('realm is "other"');
  });
});

describe('applyRename', () => {
  it('renames scope and name everywhere except history, and keeps other config fields', () => {
    const from = readConfig(root);
    applyRename(root, from, { name: 'new-product', scope: '@new', portBase: 21000 });

    expect(readConfig(root)).toEqual({ name: 'new-product', scope: '@new', portBase: 21000 });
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
    expect(
      JSON.parse(
        readFileSync(path.join(root, 'infra/keycloak/realms/new-product-realm.json'), 'utf8'),
      ),
    ).toEqual({ realm: 'new-product', displayName: 'new-product (local)' });
  });

  it('renames derived names but not longer words or other prefixes', () => {
    write('notes.txt', 'old-product-db old-product_x old-productive my-old-product\n');
    applyRename(root, readConfig(root), { name: 'new-product', scope: '@new', portBase: 15000 });
    expect(readFileSync(path.join(root, 'notes.txt'), 'utf8')).toBe(
      'new-product-db old-product_x old-productive my-old-product\n',
    );
  });

  it('checkNames reports a realm file not named <realm>-realm.json', () => {
    write('infra/keycloak/realms/local.json', { realm: 'old-product' });
    expect(checkNames(root).join('\n')).toContain('must be named "old-product-realm.json"');
  });

  it('findLeftovers reports files still using old names', () => {
    expect(findLeftovers(root, readConfig(root))).toContain('tooling/a/src/index.ts');
  });
});

describe('redisKeyPatternProblems', () => {
  it('accepts each consumer limited to <project>:<user>: and the administrator wildcard', () => {
    const command =
      'exec redis-server --user default off --user admin on "~*" "&*" "+@all" --user web on ">x" "~acme:web:*" "-@all" "+get"';
    expect(redisKeyPatternProblems(command, 'acme')).toEqual([]);
  });

  it.each([
    '"~web:*"',
    '"~other:web:*"',
    '"~acme-old:web:*"',
    '"~acme*"',
    '"~acme:*"',
    '"~acme:jobs:*"',
    '"~*"',
    'allkeys',
    '~acme:other:*',
    '"%R~acme:other:*"',
    '"%RW~*"',
  ])('refuses the web user the key permission %s for project acme', (rule) => {
    const problems = redisKeyPatternProblems(
      `--user web on "~acme:web:*" ${rule} "-@all" --user jobs on "~acme:jobs:*"`,
      'acme',
    );
    expect(problems).toEqual([
      `infra/compose.yaml: Redis user "web" has key permission "${rule.replaceAll('"', '')}"; only "~acme:web:*" is allowed`,
    ]);
  });

  it('holds for the redis service of the repository compose file', () => {
    const compose = readFileSync(
      path.join(import.meta.dirname, '..', '..', '..', 'infra', 'compose.yaml'),
      'utf8',
    );
    const command = redisCommand(compose) ?? '';
    expect(command).toContain('"~saas-foundation:web:*"');
    expect(
      redisKeyPatternProblems(
        command,
        readConfig(path.join(import.meta.dirname, '..', '..', '..')).name,
      ),
    ).toEqual([]);
  });

  it('finds no command when there is no redis service', () => {
    expect(redisCommand('services:\n  web:\n    image: x\n')).toBeUndefined();
  });
});
