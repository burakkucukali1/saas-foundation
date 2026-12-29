import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CI_VERSION,
  imageVersion,
  localImage,
  publishedState,
  registryImage,
  releaseServices,
  RUNTIME_STAGE,
  scanBuildArgs,
} from '../src/ci/images.ts';
import { releaseVersion, workspaceVersions } from '../src/ci/release.ts';
import { readConfig } from '../src/project/names.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

describe('releaseServices', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('releases every service with a Dockerfile and nothing from examples', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'release-services-'));
    dirs.push(root);
    for (const [dir, dockerfile] of [
      ['services/billing', true],
      ['services/alpha', true],
      ['services/notes', false],
      ['examples/sample', true],
    ] as const) {
      mkdirSync(path.join(root, dir), { recursive: true });
      if (dockerfile) writeFileSync(path.join(root, dir, 'Dockerfile'), 'FROM scratch\n');
    }
    expect(releaseServices(root)).toEqual(['alpha', 'billing']);
  });

  it('releases the tenancy and access services of this repository, not the sample', () => {
    // A copy may add services (`pnpm service:new`); they are released too.
    const services = releaseServices(ROOT);
    expect(services).toEqual(expect.arrayContaining(['access', 'tenancy']));
    expect(services).not.toContain('sample');
  });
});

describe('image names', () => {
  it('names the local and the registry image after the project and the service', () => {
    expect(localImage('example-product', 'tenancy', '1.2.3')).toBe('example-product-tenancy:1.2.3');
    expect(registryImage('Example-Owner', 'example-product', 'access', '1.2.3')).toBe(
      'ghcr.io/example-owner/example-product-access:1.2.3',
    );
  });

  it.each(['', 'owner/other', '-owner', 'owner name'])('refuses the owner %j', (owner) => {
    expect(() => registryImage(owner, 'example-product', 'access', '1.0.0')).toThrow();
  });
});

describe('scanBuildArgs', () => {
  // docs/adr/0047: a cached `apk upgrade` layer would keep the packages of the first build.
  it('builds the runtime stage without the cache, from the repository root', () => {
    const args = scanBuildArgs('services/tenancy/Dockerfile', 'example-product-tenancy:ci', [
      '--label',
      'org.opencontainers.image.version=ci',
    ]);
    expect(args).toEqual([
      'build',
      '-f',
      'services/tenancy/Dockerfile',
      '--no-cache-filter',
      RUNTIME_STAGE,
      '-t',
      'example-product-tenancy:ci',
      '--label',
      'org.opencontainers.image.version=ci',
      '.',
    ]);
    expect(RUNTIME_STAGE).toBe('runtime');
  });
});

describe('releaseVersion', () => {
  const versions = (version: string): Map<string, string> =>
    new Map([
      ['@example/a', version],
      ['@example/b', version],
    ]);

  it('returns the version when the tag matches every package', () => {
    expect(releaseVersion('v1.2.3', versions('1.2.3'))).toBe('1.2.3');
    expect(releaseVersion('v2.0.0-rc.1', versions('2.0.0-rc.1'))).toBe('2.0.0-rc.1');
  });

  it.each(['1.2.3', 'v1.2', 'v01.2.3', 'release-1.2.3', 'v1.2.3;x'])(
    'refuses the tag %s',
    (tag) => {
      expect(() => releaseVersion(tag, versions('1.2.3'))).toThrow('Not a release tag');
    },
  );

  it('refuses a tag that a package version disagrees with, naming the package', () => {
    const mixed = new Map([
      ['@example/a', '1.2.3'],
      ['@example/b', '1.2.2'],
    ]);
    expect(() => releaseVersion('v1.2.3', mixed)).toThrow('@example/b@1.2.2');
  });

  it('names at most three disagreeing packages', () => {
    const many = new Map(['a', 'b', 'c', 'd', 'e'].map((name) => [`@example/${name}`, '0.9.0']));
    expect(() => releaseVersion('v1.0.0', many)).toThrow('@example/c@0.9.0 and 2 more');
  });

  it('refuses an empty workspace', () => {
    expect(() => releaseVersion('v1.0.0', new Map())).toThrow('No workspace packages');
  });
});

describe('imageVersion', () => {
  it('scans the ci tag when no version is given, and a release version when one is', () => {
    expect(imageVersion(undefined, 'scan')).toBe(CI_VERSION);
    expect(imageVersion('1.2.3', 'scan')).toBe('1.2.3');
    expect(imageVersion('1.2.3-rc.1', 'push')).toBe('1.2.3-rc.1');
  });

  it('never pushes without a release version, the ci tag included', () => {
    expect(() => imageVersion(undefined, 'push')).toThrow('--version is required');
    expect(() => imageVersion(CI_VERSION, 'push')).toThrow('Not a release version');
  });

  it.each(['latest', 'v1.2.3', '1.2', '1.2.3 --push'])('refuses the version %j', (value) => {
    expect(() => imageVersion(value, 'scan')).toThrow('Not a release version');
  });
});

describe('publishedState', () => {
  it('reads exit 0 as published and a not-found answer as absent', () => {
    expect(publishedState(0, '')).toBe('published');
    expect(publishedState(1, 'manifest unknown: manifest unknown')).toBe('absent');
    expect(publishedState(1, 'no such manifest: ghcr.io/example-owner/example-access:1.0.0')).toBe(
      'absent',
    );
  });

  it.each([
    'unauthorized: authentication required',
    'denied: permission_denied: write_package',
    'dial tcp: lookup ghcr.io: no such host',
    '',
  ])('refuses to guess when the registry did not answer: %j', (stderr) => {
    expect(() => publishedState(1, stderr)).toThrow('Could not ask the registry');
  });
});

describe('workspaceVersions', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function workspace(globs: readonly string[], packages: Record<string, string>): string {
    const root = mkdtempSync(path.join(tmpdir(), 'workspace-versions-'));
    dirs.push(root);
    const list = globs.map((glob) => `  - '${glob}'\n`).join('');
    writeFileSync(path.join(root, 'pnpm-workspace.yaml'), `packages:\n${list}`);
    for (const [dir, version] of Object.entries(packages)) {
      mkdirSync(path.join(root, dir), { recursive: true });
      const name = `@example/${path.basename(dir)}`;
      writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify({ name, version }));
    }
    return root;
  }

  it('reads every package under the workspace globs, and nothing else', () => {
    const root = workspace(['libs/*', 'apps/*'], {
      'libs/one': '1.0.0',
      'apps/two': '0.9.0',
      'other/three': '5.0.0',
    });
    expect(workspaceVersions(root)).toEqual(
      new Map([
        ['@example/one', '1.0.0'],
        ['@example/two', '0.9.0'],
      ]),
    );
  });

  it('refuses a glob it cannot read instead of skipping packages', () => {
    expect(() => workspaceVersions(workspace(['libs/**'], {}))).toThrow(
      'Unsupported workspace glob',
    );
  });
});

describe('the workspace is versioned, not published (docs/adr/0003, docs/adr/0018)', () => {
  const { scope } = readConfig(ROOT);

  /** Every package.json under the workspace globs. */
  function manifests(): string[] {
    const workspace = parse(readFileSync(path.join(ROOT, 'pnpm-workspace.yaml'), 'utf8')) as {
      packages: string[];
    };
    return workspace.packages.flatMap((glob) => {
      const dir = path.join(ROOT, glob.replace(/\/\*$/, ''));
      // examples/ is gone after `pnpm project:remove-sample` (docs/adr/0003).
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .map((entry) => path.join(dir, entry, 'package.json'))
        .filter((file) => existsSync(file));
    });
  }

  it('keeps every package private, in the project scope, at one version', () => {
    const versions = workspaceVersions(ROOT);
    expect(versions.size).toBe(manifests().length);
    expect(new Set(versions.values()).size).toBe(1);
    for (const name of versions.keys()) expect(name.startsWith(`${scope}/`), name).toBe(true);
    for (const file of manifests()) {
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      expect(manifest['private'], file).toBe(true);
    }
  });

  it('has Changesets version every package together, private ones included', () => {
    const config = JSON.parse(
      readFileSync(path.join(ROOT, '.changeset', 'config.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(config['fixed']).toEqual([[`${scope}/*`]]);
    expect(config['privatePackages']).toEqual({ version: true, tag: false });
    expect(config['ignore']).toEqual([]);
  });
});
