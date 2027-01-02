import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { repoRoot } from '../src/project/repo-root.ts';
import {
  generateService,
  renderTemplate,
  SAMPLE,
  TEMPLATE_DIR,
  templateDrift,
  validateServiceName,
  workspaceVersion,
} from '../src/service/template.ts';

const roots: string[] = [];

/** A repository root holding a small template, so the tests do not depend on the real one. */
function fakeRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'service-template-'));
  roots.push(root);
  const files: Record<string, string> = {
    'package.json.template':
      '{ "name": "@workspace/__name__-service", "version": "__version__" }\n',
    'src/config.ts': "export const SERVICE_NAME = '__name__';\n",
    'migrations/README.md':
      'Roles: __name___migrator, __name___app. Folder: __location__/__name__.\n',
    'node_modules/ignored.js': 'never copied\n',
  };
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, TEMPLATE_DIR, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('validateServiceName', () => {
  it.each(['orders', 'billing2', 'ab'])('accepts %s', (name) => {
    expect(() => {
      validateServiceName(name);
    }).not.toThrow();
  });

  it.each(['', 'a', 'Orders', '2orders', 'order-service', 'order_service', 'a'.repeat(31), '../x'])(
    'refuses "%s"',
    (name) => {
      expect(() => {
        validateServiceName(name);
      }).toThrow(/lowercase letters and digits/);
    },
  );

  it.each([
    'db',
    'http',
    'template',
    'postgres',
    'template0',
    'template1',
    'pg',
    'keycloak',
    'auth',
    'messaging',
    'tenancy',
    'guest',
    'admin',
    'operator',
  ])('refuses the reserved name %s', (name) => {
    expect(() => {
      validateServiceName(name);
    }).toThrow(/reserved/);
  });
});

describe('renderTemplate', () => {
  it('replaces placeholders in paths and contents and drops the .template suffix', () => {
    const root = fakeRoot();
    const rendered = renderTemplate(path.join(root, TEMPLATE_DIR), {
      name: 'orders',
      location: 'services',
    });
    expect([...rendered.keys()].sort()).toEqual([
      'migrations/README.md',
      'package.json',
      'src/config.ts',
    ]);
    expect(rendered.get('package.json')).toBe(
      '{ "name": "@workspace/orders-service", "version": "0.0.0" }\n',
    );
    expect(rendered.get('migrations/README.md')).toBe(
      'Roles: orders_migrator, orders_app. Folder: services/orders.\n',
    );
  });

  it('refuses an invalid name before reading anything', () => {
    expect(() =>
      renderTemplate(path.join(fakeRoot(), TEMPLATE_DIR), { name: 'Bad', location: 'services' }),
    ).toThrow(/lowercase/);
  });
});

describe('workspaceVersion', () => {
  function withScriptsManifest(manifest: object): string {
    const root = fakeRoot();
    mkdirSync(path.join(root, 'tooling', 'scripts'), { recursive: true });
    writeFileSync(path.join(root, 'tooling', 'scripts', 'package.json'), JSON.stringify(manifest));
    return root;
  }

  it('reads the version every package shares', () => {
    expect(workspaceVersion(withScriptsManifest({ version: '0.3.1' }))).toBe('0.3.1');
    expect(workspaceVersion(repoRoot)).toMatch(/^\d+\.\d+\.\d+/);
  });

  it.each([{ version: '01.0.0' }, { version: 'latest' }, {}])(
    'refuses a manifest without a valid version: %j',
    (manifest) => {
      expect(() => workspaceVersion(withScriptsManifest(manifest))).toThrow('no valid version');
    },
  );
});

describe('generateService', () => {
  it('writes the rendered service under its location', () => {
    const root = fakeRoot();
    expect(generateService(root, { name: 'orders', location: 'services' })).toBe('services/orders');
    expect(readFileSync(path.join(root, 'services/orders/src/config.ts'), 'utf8')).toBe(
      "export const SERVICE_NAME = 'orders';\n",
    );
    expect(existsSync(path.join(root, 'services/orders/node_modules'))).toBe(false);
  });

  it('refuses to overwrite an existing folder', () => {
    const root = fakeRoot();
    mkdirSync(path.join(root, 'services/orders'), { recursive: true });
    writeFileSync(path.join(root, 'services/orders/keep.txt'), 'mine\n');
    expect(() => generateService(root, { name: 'orders', location: 'services' })).toThrow(
      /already exists/,
    );
    expect(readFileSync(path.join(root, 'services/orders/keep.txt'), 'utf8')).toBe('mine\n');
  });

  it('refuses a name that the other location already uses (same package, database and roles)', () => {
    const root = fakeRoot();
    mkdirSync(path.join(root, 'examples/orders'), { recursive: true });
    expect(() => generateService(root, { name: 'orders', location: 'services' })).toThrow(
      'examples/orders already exists',
    );
    expect(existsSync(path.join(root, 'services/orders'))).toBe(false);
  });
});

describe('the real template', () => {
  const rendered = renderTemplate(path.join(repoRoot, TEMPLATE_DIR), {
    name: 'orders',
    location: 'services',
  });

  it('leaves no placeholder and no trace of the sample in a service with another name', () => {
    for (const [file, content] of rendered) {
      expect(file).not.toMatch(/__name__|__location__|sample/);
      expect(content, file).not.toMatch(/__name__|__location__|sample/i);
    }
  });

  it('has the same messaging migrations as every service', () => {
    const services = readdirSync(path.join(repoRoot, 'services'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join('services', entry.name));
    expect(services).not.toEqual([]);
    for (const file of [
      '1766200000000_create-messaging.sql',
      '1767900000000_add-inbox-event-type.sql',
    ]) {
      const read = (owner: string): string =>
        readFileSync(path.join(repoRoot, owner, 'migrations', file), 'utf8');
      for (const service of services) expect(read(service), service).toBe(read(TEMPLATE_DIR));
    }
  });

  it('gives the package the version it is rendered with', () => {
    const versioned = renderTemplate(path.join(repoRoot, TEMPLATE_DIR), {
      name: 'orders',
      location: 'services',
      version: '1.4.0',
    });
    expect(JSON.parse(versioned.get('package.json') ?? '{}')).toMatchObject({ version: '1.4.0' });
    expect(JSON.parse(rendered.get('package.json') ?? '{}')).toMatchObject({ version: '0.0.0' });
  });

  it('names the package, image folder and database roles after the service', () => {
    expect(JSON.parse(rendered.get('package.json') ?? '{}')).toMatchObject({
      name: '@workspace/orders-service',
    });
    expect(rendered.get('Dockerfile')).toContain('WORKDIR /app/services/orders');
    expect(rendered.get('Dockerfile')).toContain('turbo prune @workspace/orders-service');
    expect(rendered.get('README.md')).toContain('orders_migrator');
  });

  it('takes every outside dependency from the pnpm catalog, which Dependabot bumps (docs/adr/0029)', () => {
    const manifest = JSON.parse(rendered.get('package.json') ?? '{}') as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const specs = Object.entries({ ...manifest.dependencies, ...manifest.devDependencies });
    const outside = specs.filter(([name]) => !name.startsWith('@workspace/'));
    expect(outside.length).toBeGreaterThan(0);
    for (const [name, spec] of outside) expect(spec, name).toBe('catalog:');
    const workspaceFile = readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8');
    const { catalog } = z
      .object({ catalog: z.record(z.string(), z.string().min(1)) })
      .parse(parse(workspaceFile));
    for (const [name] of outside) expect(Object.hasOwn(catalog, name), name).toBe(true);
  });
});

describe('templateDrift', () => {
  it('is empty for a freshly generated service', () => {
    const root = fakeRoot();
    generateService(root, { name: 'orders', location: 'examples' });
    expect(templateDrift(root, { name: 'orders', location: 'examples' })).toEqual([]);
  });

  it('reports changed, missing and extra files', () => {
    const root = fakeRoot();
    generateService(root, { name: 'orders', location: 'examples' });
    const dir = path.join(root, 'examples/orders');
    writeFileSync(path.join(dir, 'src/config.ts'), "export const SERVICE_NAME = 'other';\n");
    rmSync(path.join(dir, 'migrations/README.md'));
    writeFileSync(path.join(dir, 'src/extra.ts'), 'export {};\n');
    expect(templateDrift(root, { name: 'orders', location: 'examples' }).sort()).toEqual([
      'differs from the template: src/config.ts',
      'missing in the service: migrations/README.md',
      'not in the template: src/extra.ts',
    ]);
  });

  it('ignores the changelog Changesets writes, and finds a version behind the workspace', () => {
    const root = fakeRoot();
    generateService(root, { name: 'orders', location: 'examples', version: '0.1.0' });
    writeFileSync(path.join(root, 'examples/orders/CHANGELOG.md'), '# orders\n\n## 0.1.0\n');
    expect(templateDrift(root, { name: 'orders', location: 'examples', version: '0.1.0' })).toEqual(
      [],
    );
    expect(templateDrift(root, { name: 'orders', location: 'examples', version: '0.2.0' })).toEqual(
      ['differs from the template: package.json'],
    );
  });

  // examples/ is deletable (docs/adr/0003); without the sample there is nothing to compare.
  it.skipIf(!existsSync(path.join(repoRoot, SAMPLE.location, SAMPLE.name)))(
    'finds no drift between the real template and examples/sample at the workspace version',
    () => {
      expect(templateDrift(repoRoot, { ...SAMPLE, version: workspaceVersion(repoRoot) })).toEqual(
        [],
      );
    },
  );
});

describe('pnpm service:new', () => {
  const CLI = path.join(import.meta.dirname, '..', 'src', 'service', 'service-new-cli.ts');

  // Only refusals: a valid call would write into the repository.
  it.each([[[]], [['orders', '--force']], [['--example']]])(
    'prints the usage and fails for arguments %j',
    (args) => {
      const result = spawnSync(process.execPath, [CLI, ...args], {
        encoding: 'utf8',
        timeout: 15_000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Usage: pnpm service:new <name> [--example]');
    },
  );

  it('fails without writing anything for an invalid name', () => {
    const result = spawnSync(process.execPath, [CLI, 'Bad-Name'], {
      encoding: 'utf8',
      timeout: 15_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('lowercase letters and digits');
    expect(existsSync(path.join(repoRoot, 'services', 'Bad-Name'))).toBe(false);
  });
});
