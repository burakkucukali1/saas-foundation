import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { repoRoot } from '../src/project/repo-root.ts';

// The handbook and the workflows against the repository: what nobody notices when it is forgotten.

const read = (...parts: string[]): string => readFileSync(path.join(repoRoot, ...parts), 'utf8');

describe('the command tables of the handbook', () => {
  it('have a row for every script of the root package.json, and no other', () => {
    const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    const [, tables = ''] = read('docs', 'running-and-checking.md').split(
      '## Every `pnpm` command',
    );
    // The first column of each row: one or more commands in backticks.
    const documented = new Set(
      tables
        .split('\n')
        .filter((line) => line.startsWith('|'))
        .flatMap((line) => [...(line.split(' | ')[0] ?? '').matchAll(/`pnpm ([\w:-]+)/g)])
        .map((match) => match[1]),
    );
    documented.delete('install');
    expect([...documented].toSorted()).toEqual(Object.keys(scripts).toSorted());
  });
});

describe('the integration tests in CI (docs/adr/0055)', () => {
  interface Job {
    readonly steps: readonly { readonly run?: string }[];
  }
  const { jobs } = parse(read('.github', 'workflows', 'ci.yml')) as { jobs: Record<string, Job> };
  const runsOf = (job: string): string[] =>
    (jobs[job]?.steps ?? []).flatMap(({ run }) =>
      run?.startsWith('pnpm test:integration') === true ? [run] : [],
    );

  it('run every package that starts a Keycloak in a step of its own, and only there', () => {
    const packages = [
      ...new Set(
        globSync('{packages,services,apps,examples}/*/test-integration/**/*.{ts,tsx}', {
          cwd: repoRoot,
          exclude: ['**/node_modules/**'],
        })
          .filter((file) => read(file).includes('startTestKeycloak('))
          .map((file) => file.split(path.sep).slice(0, 2).join('/')),
      ),
    ].toSorted();
    expect(packages).not.toEqual([]);
    expect(packages.filter((name) => !existsSync(path.join(repoRoot, name)))).toEqual([]);
    expect(runsOf('integration-keycloak').toSorted()).toEqual(
      packages.map((name) => `pnpm test:integration --filter=./${name}`).toSorted(),
    );
    const [services = '', ...more] = runsOf('integration-services');
    expect(more).toEqual([]);
    expect([...services.matchAll(/--filter=!\.\/([\w/-]+)/g)].map((match) => match[1])).toEqual(
      packages.toReversed().toSorted((a = '', b = '') => services.indexOf(a) - services.indexOf(b)),
    );
  });
});
