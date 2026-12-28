import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkNames, redisCommand, redisKeyPatternProblems } from '../src/project/check-names.ts';
import {
  applyRename,
  defaultDisplayName,
  findLeftovers,
  nameSpellings,
  readConfig,
  reservedNameProblem,
  targetConfig,
  validateConfig,
} from '../src/project/names.ts';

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
    displayName: 'Old Product',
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
    const config = {
      name: 'my-product',
      scope: '@my-product',
      displayName: 'My Product & Co.',
      portBase: 20000,
    };
    expect(validateConfig(config)).toEqual(config);
  });

  it.each([
    { name: 'My Product', scope: '@x', displayName: 'Ok', portBase: 15000 },
    { name: 'ok', scope: 'no-at', displayName: 'Ok', portBase: 15000 },
    { name: '-bad', scope: '@x', displayName: 'Ok', portBase: 15000 },
    { name: 'ok', scope: '@x', displayName: 'Ok' },
    { name: 'ok', scope: '@x', displayName: 'Ok', portBase: 80 },
    { name: 'ok', scope: '@x', displayName: 'Ok', portBase: '15000' },
    { name: 'ok', scope: '@x', portBase: 15000 },
    { name: 'ok', scope: '@x', displayName: ' Ok', portBase: 15000 },
    { name: 'ok', scope: '@x', displayName: 'Ok "quoted"', portBase: 15000 },
    { name: 'ok', scope: '@x', displayName: 'A'.repeat(61), portBase: 15000 },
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
    const to = { name: 'new-product', scope: '@new', displayName: 'New Product', portBase: 21000 };
    applyRename(root, from, to);

    expect(readConfig(root)).toEqual(to);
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
    applyRename(root, readConfig(root), {
      name: 'new-product',
      scope: '@new',
      displayName: 'New Product',
      portBase: 15000,
    });
    expect(readFileSync(path.join(root, 'notes.txt'), 'utf8')).toBe(
      'new-product-db old-product_x old-productive my-old-product\n',
    );
  });

  it('renames the display name and the other spellings of the name, not longer words', () => {
    write('apps/web/messages/en.json', {
      app: { title: 'Old Product' },
      other: 'Old Products, Old Productive',
    });
    write(
      'notes.ts',
      [
        'const OLD_PRODUCT_URL = old_product;',
        'const oldProductConfig = new OldProduct();',
        'keep OLD_PRODUCTION old_productive oldProductive OldProducts',
        '',
      ].join('\n'),
    );
    applyRename(root, readConfig(root), {
      name: 'acme-crm',
      scope: '@acme',
      displayName: 'Acme CRM',
      portBase: 15000,
    });
    expect(JSON.parse(readFileSync(path.join(root, 'apps/web/messages/en.json'), 'utf8'))).toEqual({
      app: { title: 'Acme CRM' },
      other: 'Old Products, Old Productive',
    });
    expect(readFileSync(path.join(root, 'notes.ts'), 'utf8')).toBe(
      [
        'const ACME_CRM_URL = acme_crm;',
        'const acmeCrmConfig = new AcmeCrm();',
        'keep OLD_PRODUCTION old_productive oldProductive OldProducts',
        '',
      ].join('\n'),
    );
  });

  it('checkNames reports a realm file not named <realm>-realm.json', () => {
    write('infra/keycloak/realms/local.json', { realm: 'old-product' });
    expect(checkNames(root).join('\n')).toContain('must be named "old-product-realm.json"');
  });

  it('findLeftovers reports files still using old names', () => {
    expect(findLeftovers(root, readConfig(root))).toContain('tooling/a/src/index.ts');
  });

  it.each([
    ['the display name', 'Welcome to Old Product.'],
    ['the snake_case name', 'db: old_product'],
    ['the SCREAMING_CASE name', 'OLD_PRODUCT_TOKEN='],
    ['the camelCase name', 'oldProduct.start()'],
    ['the PascalCase name', 'class OldProduct {}'],
  ])('findLeftovers reports %s', (_spelling, text) => {
    applyRename(root, readConfig(root), {
      name: 'new-product',
      scope: '@new',
      displayName: 'New Product',
      portBase: 15000,
    });
    write('later.txt', `${text}\n`);
    const old = { name: 'old-product', scope: '@old', displayName: 'Old Product', portBase: 15000 };
    expect(findLeftovers(root, old)).toEqual(['later.txt']);
  });

  it('findLeftovers leaves the history alone: ADRs, the changelog and FOUNDATION_BASE', () => {
    const from = readConfig(root);
    applyRename(root, from, { ...from, name: 'new-product', scope: '@new', displayName: 'New' });
    write('CHANGELOG.md', '# old-product\n');
    write('FOUNDATION_BASE', 'old-product 0123abc\n');
    expect(readFileSync(path.join(root, 'docs/adr/0001-history.md'), 'utf8')).toContain(
      'old-product',
    );
    expect(findLeftovers(root, from)).toEqual([]);
  });
});

describe('the names a project name gives', () => {
  it('spells a kebab-case name for code and for people', () => {
    expect(nameSpellings('acme-crm-suite')).toEqual({
      snake: 'acme_crm_suite',
      screaming: 'ACME_CRM_SUITE',
      camel: 'acmeCrmSuite',
      pascal: 'AcmeCrmSuite',
    });
    expect(defaultDisplayName('acme-crm')).toBe('Acme Crm');
    expect(defaultDisplayName('acme')).toBe('Acme');
  });

  it('renames a one-word name in each spelling without renaming it twice', () => {
    write('one.txt', 'acme ACME Acme acme_x\n');
    write('project.config.json', {
      name: 'acme',
      scope: '@acme',
      displayName: 'Acme Inc',
      portBase: 15000,
    });
    applyRename(root, readConfig(root), {
      name: 'zeta',
      scope: '@zeta',
      displayName: 'Zeta Inc',
      portBase: 15000,
    });
    expect(readFileSync(path.join(root, 'one.txt'), 'utf8')).toBe('zeta ZETA Zeta acme_x\n');
  });

  it.each(['Acme Inc', 'The Acme'])(
    'renames a display name that holds the name (%s) as a whole, before the name',
    (displayName) => {
      write('project.config.json', { name: 'acme', scope: '@acme', displayName, portBase: 15000 });
      write('one.txt', `Welcome to ${displayName}. Acme rocks.\n`);
      const to = { name: 'zeta', scope: '@zeta', displayName: 'Zeta Corp', portBase: 15000 };
      applyRename(root, readConfig(root), to);
      expect(readFileSync(path.join(root, 'one.txt'), 'utf8')).toBe(
        'Welcome to Zeta Corp. Zeta rocks.\n',
      );
    },
  );

  it('renames a display name with . + & literally, not as a pattern', () => {
    write('project.config.json', {
      name: 'old-product',
      scope: '@old',
      displayName: 'Old.Co+ & Sons',
      portBase: 15000,
    });
    write('one.txt', 'Old.Co+ & Sons / OldXCo+ & Sons / Old.Coo & Sons\n');
    const from = readConfig(root);
    applyRename(root, from, { ...from, displayName: 'New Co' });
    expect(readFileSync(path.join(root, 'one.txt'), 'utf8')).toBe(
      'New Co / OldXCo+ & Sons / Old.Coo & Sons\n',
    );
    write('later.txt', 'By Old.Co+ & Sons\n');
    // Only the display name changed, so only the display name can be left over in these two.
    const leftovers = findLeftovers(root, from);
    expect(leftovers).toContain('later.txt');
    expect(leftovers).not.toContain('one.txt');
  });

  it('renames the name at the end of an identifier, and the scope on its own', () => {
    write('one.ts', 'createOldProduct(); useOldProductX(); "scope": "@old"; @older @old-x\n');
    applyRename(root, readConfig(root), {
      name: 'new-product',
      scope: '@new',
      displayName: 'New Product',
      portBase: 15000,
    });
    expect(readFileSync(path.join(root, 'one.ts'), 'utf8')).toBe(
      'createNewProduct(); useNewProductX(); "scope": "@new"; @older @old-x\n',
    );
  });

  it('leaves database migrations and provisioning alone, so a migration that ran never changes', () => {
    write('services/x/migrations/1_create.sql', '-- old-product, Old Product\n');
    write('infra/postgres/init/10.sh', 'echo old-product\n');
    const from = readConfig(root);
    applyRename(root, from, { ...from, name: 'new-product', displayName: 'New Product' });
    expect(readFileSync(path.join(root, 'services/x/migrations/1_create.sql'), 'utf8')).toBe(
      '-- old-product, Old Product\n',
    );
    expect(readFileSync(path.join(root, 'infra/postgres/init/10.sh'), 'utf8')).toBe(
      'echo old-product\n',
    );
  });

  it('refuses to rename a file onto one that exists', () => {
    write('infra/keycloak/realms/new-product-realm.json', { realm: 'other' });
    const from = readConfig(root);
    expect(() =>
      applyRename(root, from, { ...from, name: 'new-product', displayName: 'New Product' }),
    ).toThrow('new-product-realm.json exists already');
    // Nothing was written before it stopped.
    expect(readFileSync(path.join(root, 'tooling/a/src/index.ts'), 'utf8')).toContain('@old/b');
    expect(readConfig(root).name).toBe('old-product');
  });

  it('renames a one-word name inside a longer identifier only as a word of its own', () => {
    write('project.config.json', {
      name: 'store',
      scope: '@store',
      displayName: 'Store App',
      portBase: 15000,
    });
    write('one.ts', 'useStore(); SessionStore; StoreX; Stores; Store;\n');
    applyRename(root, readConfig(root), {
      name: 'shop',
      scope: '@shop',
      displayName: 'Shop App',
      portBase: 15000,
    });
    expect(readFileSync(path.join(root, 'one.ts'), 'utf8')).toBe(
      'useStore(); SessionStore; ShopX; Stores; Shop;\n',
    );
  });

  it('refuses a display name equal to the name in PascalCase, which would rename code', () => {
    expect(() =>
      validateConfig({ name: 'acme', scope: '@acme', displayName: 'Acme', portBase: 15000 }),
    ).toThrow('must differ from the name in PascalCase');
  });
});

describe('reservedNameProblem', () => {
  it.each(['tenant-id', 'postgres', 'app', 'keycloak', 'outbox'])(
    'refuses "%s", a word of the database, the infrastructure or the code',
    (name) => {
      expect(reservedNameProblem(root, name)).toContain(`"${name}"`);
    },
  );

  it("refuses a service's, package's or app's folder name, and accepts others", () => {
    mkdirSync(path.join(root, 'services', 'tenancy'), { recursive: true });
    expect(reservedNameProblem(root, 'tenancy')).toBe('"tenancy" is the name of services/tenancy');
    expect(reservedNameProblem(root, 'a')).toBe('"a" is the name of tooling/a');
    expect(reservedNameProblem(root, 'acme-crm')).toBeUndefined();
  });

  it("refuses a word of the schema, read from the migrations and the database's provisioning", () => {
    write(
      'services/x/migrations/1_create.sql',
      "CREATE TABLE notes (id uuid);\nSET app.outbox_relay = 'on';\n",
    );
    write('infra/postgres/init/10.sh', 'export TENANCY_APP_PASSWORD\n');
    expect(reservedNameProblem(root, 'notes')).toBe(
      '"notes" is a word of the database schema (services/x/migrations/1_create.sql)',
    );
    expect(reservedNameProblem(root, 'outbox-relay')).toContain('database schema');
    expect(reservedNameProblem(root, 'tenancy-app-password')).toContain(
      'infra/postgres/init/10.sh',
    );
    // Part of a word is not the word: "note" is not "notes".
    expect(reservedNameProblem(root, 'note')).toBeUndefined();
  });

  it("refuses a service's database role names", () => {
    mkdirSync(path.join(root, 'services', 'billing'), { recursive: true });
    expect(reservedNameProblem(root, 'billing-app')).toBe(
      '"billing-app" is a database role of services/billing',
    );
    expect(reservedNameProblem(root, 'billing-migrator')).toContain('database role');
  });
});

describe('targetConfig (the arguments of project:init)', () => {
  const current = {
    name: 'saas-foundation',
    scope: '@workspace',
    displayName: 'SaaS Foundation',
    portBase: 15000,
  };

  it('gives a new name a display name made from it, and keeps the rest', () => {
    expect(targetConfig(current, { name: 'acme-crm' })).toEqual({
      ...current,
      name: 'acme-crm',
      displayName: 'Acme Crm',
    });
  });

  it('keeps the display name when the name stays (moving only the ports)', () => {
    expect(targetConfig(current, { name: 'saas-foundation', portBase: '16000' })).toEqual({
      ...current,
      portBase: 16000,
    });
  });

  it('takes the display name and scope as given', () => {
    expect(
      targetConfig(current, { name: 'acme', scope: '@acme', displayName: 'Acme & Co.' }),
    ).toEqual({ ...current, name: 'acme', scope: '@acme', displayName: 'Acme & Co.' });
  });

  it.each([
    [{ portBase: 'abc' }, '--port-base must be a number'],
    [{ portBase: '1.5e4' }, '--port-base must be a number'],
    [{}, '--name is required'],
  ])('refuses %j', (args, message) => {
    expect(() =>
      targetConfig(current, { ...('portBase' in args ? { name: 'acme' } : {}), ...args }),
    ).toThrow(message);
  });

  it('asks for --display-name when the one made from a long name is too long', () => {
    expect(() => targetConfig(current, { name: `a${'-b'.repeat(40)}` })).toThrow('--display-name');
  });

  it('asks for --display-name for a one-word name, whose made one equals its PascalCase', () => {
    expect(() => targetConfig(current, { name: 'acme' })).toThrow('--display-name');
    expect(targetConfig(current, { name: 'acme', displayName: 'Acme App' }).displayName).toBe(
      'Acme App',
    );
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
