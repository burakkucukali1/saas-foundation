import { describe, expect, it } from 'vitest';
import { checkDockerfile, checkWorkflow, isPinned } from '../src/ci/check-workflows.ts';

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
      'FROM scratch',
    ].join('\n');
    expect(checkDockerfile('Dockerfile', text)).toEqual([]);
  });

  it.each(['node:26-alpine', 'node@sha256:short', 'later'])(
    'refuses the unpinned base image %s',
    (image) => {
      const text = `FROM ${image}\nFROM node:26@${DIGEST} AS later\n`;
      expect(checkDockerfile('Dockerfile', text)).toEqual([
        `Dockerfile: base image "${image}" must be pinned by digest (@sha256:...)`,
      ]);
    },
  );
});
