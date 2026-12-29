import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkDockerfile, checkWorkflow, isPinned } from '../src/ci/check-workflows.ts';

const WORKFLOWS = path.resolve(import.meta.dirname, '..', '..', '..', '.github', 'workflows');

const SHA = '3d3c42e5aac5ba805825da76410c181273ba90b1';

describe('isPinned', () => {
  it.each([
    `actions/checkout@${SHA}`,
    './.github/actions/setup',
    `docker://alpine@sha256:${'a'.repeat(64)}`,
  ])('accepts %s', (uses) => {
    expect(isPinned(uses)).toBe(true);
  });

  it.each([
    'actions/checkout@v4',
    'actions/checkout@main',
    'docker://alpine:3',
    `actions/checkout@${SHA.slice(0, 7)}`,
  ])('rejects %s', (uses) => {
    expect(isPinned(uses)).toBe(false);
  });
});

describe('checkWorkflow', () => {
  it('passes a least-privilege, SHA-pinned workflow', () => {
    const yaml = `permissions:\n  contents: read\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${SHA}\n`;
    expect(checkWorkflow('ci.yml', yaml)).toEqual([]);
  });

  it('reports missing permissions and tag-pinned actions', () => {
    const yaml = 'jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v4\n';
    const problems = checkWorkflow('ci.yml', yaml).join('\n');
    expect(problems).toContain('permissions');
    expect(problems).toContain('actions/checkout@v4');
  });

  const jobWith = (on: string, permissions: string): string =>
    `on:\n${on}\npermissions:\n  contents: read\njobs:\n  release:\n    permissions:\n${permissions}\n    steps: []\n`;

  it('allows write permissions in a job of a workflow started by tag pushes only', () => {
    const yaml = jobWith("  push:\n    tags: ['v*.*.*']", '      packages: write');
    expect(checkWorkflow('release.yml', yaml)).toEqual([]);
  });

  it.each([
    ['a pull request', "  pull_request:\n  push:\n    tags: ['v*']"],
    ['a branch push', "  push:\n    branches: [main]\n    tags: ['v*']"],
    ['a manual run', "  workflow_dispatch:\n  push:\n    tags: ['v*']"],
    ['any push', '  push:'],
    [
      'a tag push that also runs on branches outside a list',
      "  push:\n    tags: ['v*']\n    branches-ignore: [main]",
    ],
    ['pushes of tags outside a list', "  push:\n    tags-ignore: ['v*']"],
  ])('refuses write permissions in a workflow started by %s', (_, on) => {
    const problems = checkWorkflow('ci.yml', jobWith(on, '      contents: write')).join('\n');
    expect(problems).toContain('job "release" has write permissions');
  });

  it.each([
    ['a list of events', 'on: [push]'],
    ['a single event name', 'on: push'],
  ])('refuses write permissions in a workflow started by %s', (_, on) => {
    const yaml = `${on}\npermissions:\n  contents: read\njobs:\n  release:\n    permissions:\n      contents: write\n    steps: []\n`;
    expect(checkWorkflow('ci.yml', yaml).join('\n')).toContain('has write permissions');
  });

  it.each(['id-token', 'actions', 'pull-requests'])(
    'refuses %s: write even in a tag workflow; a release writes only contents and packages',
    (scope) => {
      const yaml = jobWith("  push:\n    tags: ['v*.*.*']", `      ${scope}: write`);
      expect(checkWorkflow('release.yml', yaml).join('\n')).toContain(`"${scope}: write"`);
    },
  );

  it.each([
    ['a pull-request workflow', '  pull_request:'],
    ['a tag workflow', "  push:\n    tags: ['v*.*.*']"],
  ])('refuses write-all in a job of %s', (_, on) => {
    const yaml = `on:\n${on}\npermissions:\n  contents: read\njobs:\n  build:\n    permissions: write-all\n    steps: []\n`;
    expect(checkWorkflow('ci.yml', yaml).join('\n')).toContain('job "build": "write-all"');
  });

  it('refuses permission values it cannot read, and YAML merge keys', () => {
    const odd = jobWith('  pull_request:', '      contents: admin');
    expect(checkWorkflow('ci.yml', odd).join('\n')).toContain('must be read, write or none');
    const merged = [
      'on:',
      '  pull_request:',
      'permissions:',
      '  contents: read',
      'x-write: &write',
      '  packages: write',
      'jobs:',
      '  build:',
      '    permissions:',
      '      <<: *write',
      '    steps: []',
    ].join('\n');
    expect(checkWorkflow('ci.yml', merged).join('\n')).toContain('merge keys');
  });

  it('refuses write permissions at the top level, also in a tag workflow', () => {
    const yaml = "on:\n  push:\n    tags: ['v*']\npermissions:\n  packages: write\njobs: {}\n";
    expect(checkWorkflow('release.yml', yaml).join('\n')).toContain('must be read-only');
  });

  it('passes the repository workflows', () => {
    for (const file of ['ci.yml', 'release.yml']) {
      const text = readFileSync(path.join(WORKFLOWS, file), 'utf8');
      expect(checkWorkflow(file, text)).toEqual([]);
    }
  });

  it('rejects write-all', () => {
    expect(checkWorkflow('ci.yml', 'permissions: write-all\njobs: {}\n').join('\n')).toContain(
      'write-all',
    );
  });
});

describe('checkDockerfile', () => {
  const DIGEST = `sha256:${'a'.repeat(64)}`;

  it('accepts base images pinned by digest, earlier stages and scratch', () => {
    const text = [
      `FROM node:26-alpine@${DIGEST} AS tools`,
      'FROM tools AS prune',
      `FROM --platform=linux/amd64 node:26-alpine@${DIGEST}`,
      'COPY --from=prune /out /app',
      'FROM scratch AS runtime',
    ].join('\n');
    expect(checkDockerfile('Dockerfile', text)).toEqual([]);
  });

  it.each(['node:26-alpine', 'node@sha256:short', 'later'])(
    'refuses the unpinned base image %s',
    (image) => {
      const text = `FROM ${image}\nFROM node:26@${DIGEST} AS later\nFROM later AS runtime\n`;
      expect(checkDockerfile('Dockerfile', text)).toEqual([
        `Dockerfile: base image "${image}" must be pinned by digest (@sha256:...)`,
      ]);
    },
  );

  // docs/adr/0047: the scan builds the `runtime` stage without the cache, and its `apk upgrade`
  // brings the pinned Alpine base's packages up to date.
  const runtime = (lines: readonly string[]): string =>
    [`FROM node:26-alpine@${DIGEST} AS tools`, ...lines, 'USER node'].join('\n');

  it('accepts an Alpine final stage named runtime that first upgrades its packages', () => {
    const text = runtime([
      `FROM node:26-alpine@${DIGEST} AS runtime`,
      'ENV NODE_ENV=production',
      'RUN apk upgrade --no-cache',
      'RUN rm -rf /usr/local/lib/node_modules/npm',
    ]);
    expect(checkDockerfile('Dockerfile', text)).toEqual([]);
  });

  it('refuses a final stage with another name, which the scan would build from the cache', () => {
    const text = runtime([`FROM node:26-alpine@${DIGEST} AS final`, 'RUN apk upgrade --no-cache']);
    expect(checkDockerfile('Dockerfile', text)).toEqual([
      'Dockerfile: the final stage must be named "runtime" (FROM ... AS runtime)',
    ]);
  });

  it.each([
    ['without an upgrade', ['RUN rm -rf /usr/local/lib/node_modules/npm']],
    ['with the upgrade after another step', ['RUN rm -rf /opt/yarn', 'RUN apk upgrade --no-cache']],
    ['with an upgrade that keeps a package cache', ['RUN apk upgrade']],
  ])('refuses an Alpine final stage %s', (_case, steps) => {
    const text = runtime([`FROM node:26-alpine@${DIGEST} AS runtime`, ...steps]);
    expect(checkDockerfile('Dockerfile', text)).toEqual([
      'Dockerfile: the final stage\'s first RUN must be "apk upgrade --no-cache"',
    ]);
  });
});
