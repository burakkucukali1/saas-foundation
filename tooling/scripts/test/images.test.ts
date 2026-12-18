import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { localImage, registryImage, releaseServices, releaseVersion } from '../src/ci/images.ts';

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
    expect(releaseServices(ROOT)).toEqual(['access', 'tenancy']);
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

  it('refuses an empty workspace', () => {
    expect(() => releaseVersion('v1.0.0', new Map())).toThrow('No workspace packages');
  });
});
