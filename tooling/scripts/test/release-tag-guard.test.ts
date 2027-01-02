import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyGitCommand, type ReleaseTagState } from '../src/hooks/git-push-guard.ts';
import { evaluate } from '../src/hooks/protect-files.ts';
import { releaseTagState as readTagState, TIMEOUT_MS } from '../src/hooks/release-tag-state.ts';

// Creating and pushing one new release tag (docs/adr/0014): two exact forms. That the user confirmed
// the tag is a working agreement the guard cannot see.

const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const CREATE = `git tag -a v1.2.3 ${COMMIT} -m "v1.2.3: a release"`;
const PUSH = 'git push origin v1.2.3';

const NEW: ReleaseTagState = { local: 'none', onRemote: false };
const CREATED: ReleaseTagState = { local: 'annotated', onRemote: false };

/** A lookup that answers `state` for every tag and records what it was asked. */
function lookup(state: ReleaseTagState | undefined) {
  return vi.fn<(tag: string) => ReleaseTagState | undefined>(() => state);
}

describe('creating a release tag', () => {
  it.each([
    ['v1.2.3', CREATE],
    // The form of the first release: two texts with commas, colons and hyphens inside words.
    [
      'v1.0.0',
      `git tag -a v1.0.0 ${COMMIT} -m "v1.0.0: first release of the SaaS foundation" -m "Authentication with two-factor, workspaces and members, roles, plans and billing, audit, notifications and emails, observability, and the web app. Upgrade steps and known limitations: CHANGELOG.md."`,
    ],
  ])('allows one new annotated tag on a full commit hash: %s', (tag, command) => {
    const releaseTagState = lookup(NEW);
    expect(classifyGitCommand(command, { releaseTagState })).toBeUndefined();
    expect(releaseTagState.mock.calls).toEqual([[tag]]);
  });

  it.each([
    ['exists here', CREATED],
    ['exists here as a lightweight tag', { local: 'other', onRemote: false }],
    ['exists on GitHub only', { local: 'none', onRemote: true }],
  ] as const)('refuses a tag that %s', (_label, state) => {
    expect(classifyGitCommand(CREATE, { releaseTagState: lookup(state) })).toMatch(
      /exists already/,
    );
  });

  it.each([
    'git tag v1.2.3',
    `git tag v1.2.3 ${COMMIT}`,
    `git tag -a v1.2.3 ${COMMIT}`,
    `git tag -a v1.2.3 ${COMMIT} -m`,
    `git tag -a v1.2.3 ${COMMIT} -m -m x`,
    'git tag -a v1.2.3 -m x',
    'git tag -a v1.2.3 HEAD -m x',
    'git tag -a v1.2.3 0123456 -m x',
    'git tag -a v1.2.3 main -m x',
    `git tag -a 1.2.3 ${COMMIT} -m x`,
    `git tag -a v1.2 ${COMMIT} -m x`,
    `git tag -a v01.2.3 ${COMMIT} -m x`,
    `git tag -a v1.2.3-rc.1 ${COMMIT} -m x`,
    `git tag -a stage/x ${COMMIT} -m x`,
    `git tag -f -a v1.2.3 ${COMMIT} -m x`,
    `git tag -af v1.2.3 ${COMMIT} -m x`,
    `git tag -a v1.2.3 ${COMMIT} -m x -f`,
    `git tag -a v1.2.3 ${COMMIT} -m x --force`,
    `git tag -a v1.2.3 ${COMMIT} -F notes.txt`,
    `git tag -s v1.2.3 ${COMMIT} -m x`,
    `git -C ../other tag -a v1.2.3 ${COMMIT} -m x`,
    'git tag -d v1.2.3',
    'git tag --delete v1.2.3',
    'git tag --list -d v1.2.3',
    'git tag --sort=refname v1.2.3',
    `git update-ref refs/tags/v1.2.3 ${COMMIT}`,
    'git update-ref -d refs/tags/v1.2.3',
    'git update-ref --stdin',
    'git update-ref --std',
    // A text cannot hold a word that starts with a hyphen: without its quotes it reads as a flag.
    `git tag -a v1.2.3 ${COMMIT} -m "a - b"`,
    'git fetch --tags --force',
    'git fetch -tf',
    'git fetch --prune --prune-tags',
    'git fetch -P',
    'git fetch . +refs/tags/v1.2.2:refs/tags/v1.2.3',
    'git fetch origin main:tags/v1.2.3',
    'git pull --tags --force',
  ])('refuses %s, whatever tags exist', (command) => {
    const releaseTagState = lookup(NEW);
    expect(classifyGitCommand(command, { releaseTagState })).toMatch(/a tag is created only as/);
    expect(releaseTagState).not.toHaveBeenCalled();
  });

  it.each([
    'git tag',
    'git tag --list',
    'git tag -l v1.2.3',
    'git tag -n1 --sort=-version:refname',
    'git tag --points-at HEAD',
    `git tag --contains ${COMMIT}`,
    'git describe --tags',
    'git fetch --prune',
    'git fetch origin main',
    'git pull --ff-only',
    'git update-ref refs/heads/stage/x HEAD',
  ])('ignores commands that change no tag: %s', (command) => {
    expect(classifyGitCommand(command)).toBeUndefined();
  });
});

describe('pushing a release tag', () => {
  it('allows `git push origin v<major>.<minor>.<patch>` for a new tag that exists here', () => {
    const releaseTagState = lookup(CREATED);
    expect(classifyGitCommand(PUSH, { releaseTagState })).toBeUndefined();
    expect(releaseTagState).toHaveBeenCalledWith('v1.2.3');
  });

  it('refuses a tag that is on GitHub already', () => {
    expect(
      classifyGitCommand(PUSH, { releaseTagState: lookup({ ...CREATED, onRemote: true }) }),
    ).toMatch(/never moved or reused/);
  });

  // Without the tag here, the same words would push a branch of that name.
  it.each(['none', 'other'] as const)('refuses a tag whose local state is %s', (local) => {
    expect(
      classifyGitCommand(PUSH, { releaseTagState: lookup({ local, onRemote: false }) }),
    ).toMatch(/exists here as an annotated tag/);
  });

  it.each([
    'git push --force origin v1.2.3',
    'git push -f origin v1.2.3',
    'git push origin v1.2.3 --force',
    'git push origin v1.2.3 -f',
    'git push --force-with-lease origin v1.2.3',
    'git push origin +v1.2.3',
    'git push origin --delete v1.2.3',
    'git push origin -d v1.2.3',
    'git push --delete origin v1.2.3',
    'git push origin :v1.2.3',
    'git push origin :refs/tags/v1.2.3',
    'git push --tags',
    'git push --tags origin',
    'git push origin --tags',
    'git push origin v1.2.3 --tags',
    'git push --follow-tags origin stage/x',
    'git push --mirror origin',
    'git push origin --mirror',
    'git push origin v1.2.3 v1.2.4',
    'git push origin v1.2.3 main',
    'git push origin v1.2.3 stage/x',
    'git push origin v1.2.3:v1.2.4',
    'git push origin v1.2.3:refs/heads/main',
    'git push origin refs/tags/v1.2.3',
    'git push origin tag v1.2.3',
    'git push -u origin v1.2.3',
    'git push upstream v1.2.3',
    'git push origin v1.2',
    'git push origin v1.2.3-rc.1',
    'git push origin v1.02.3',
    'git push origin 1.2.3',
    'git push origin main',
    'git push origin HEAD:main',
    'git push origin feature/x',
    'git -C . push origin v1.2.3',
    'git rebase -x "git push origin v1.2.3" HEAD~1',
  ])('refuses %s, whatever tags exist', (command) => {
    const releaseTagState = lookup(CREATED);
    expect(classifyGitCommand(command, { releaseTagState })).toMatch(/git push is allowed only as/);
    expect(releaseTagState).not.toHaveBeenCalled();
  });
});

describe('both release tag forms', () => {
  it.each([CREATE, PUSH])('are refused when the tags cannot be read: %s', (command) => {
    expect(classifyGitCommand(command, { releaseTagState: lookup(undefined) })).toMatch(
      /could not be/,
    );
    expect(classifyGitCommand(command)).toMatch(/could not be/);
  });

  it.each([
    `${CREATE} && ${PUSH}`,
    `${PUSH} && git push origin v1.2.4`,
    `${PUSH} && git push origin --delete stage/x`,
  ])('are refused with a second one in the same command: %s', (command) => {
    const releaseTagState = lookup(CREATED);
    expect(classifyGitCommand(command, { releaseTagState })).toMatch(/per command/);
    expect(releaseTagState).not.toHaveBeenCalled();
  });

  it.each([CREATE, PUSH])('are refused away from the project directory: %s', (command) => {
    const releaseTagState = lookup(command === CREATE ? NEW : CREATED);
    expect(classifyGitCommand(command, { insideProject: false, releaseTagState })).toMatch(
      /only from the project directory/,
    );
    expect(classifyGitCommand(`cd ../other && ${command}`, { releaseTagState })).toMatch(
      /another repository/,
    );
    expect(releaseTagState).not.toHaveBeenCalled();
  });

  it.each([
    `git status && ${PUSH}`,
    `${PUSH} && git push -u origin stage/x`,
    `export GIT_COMMON_DIR=../other/.git; ${PUSH}`,
    `XDG_CONFIG_HOME=/tmp/x ${PUSH}`,
    `timeout 60 ${PUSH}`,
    `git log -1 && ${CREATE}`,
  ])('are refused unless they stand alone: %s', (command) => {
    const releaseTagState = lookup(command.includes('push') ? CREATED : NEW);
    expect(classifyGitCommand(command, { releaseTagState })).toMatch(/a command of its own/);
    expect(releaseTagState).not.toHaveBeenCalled();
  });

  it.each([
    `env -C ../other ${PUSH}`,
    `env --chdir=../other ${PUSH}`,
    `command cd ../other && ${PUSH}`,
  ])('are refused when the directory changes out of sight: %s', (command) => {
    const releaseTagState = lookup(CREATED);
    expect(classifyGitCommand(command, { releaseTagState })).toMatch(/another repository/);
    expect(releaseTagState).not.toHaveBeenCalled();
  });

  it('are refused in a directory below the root, which may be another repository', () => {
    vi.stubEnv('CLAUDE_PROJECT_DIR', 'C:/Work/repo');
    const push = (cwd: string) =>
      evaluate(
        { tool_name: 'Bash', tool_input: { command: PUSH }, cwd },
        undefined,
        lookup(CREATED),
      );
    expect(push('C:/Work/repo/.tmp/copy').reason).toMatch(/root directory/);
    expect(push('C:\\Work\\repo')).toEqual({ blocked: false });
    vi.unstubAllEnvs();
  });

  it('are refused when another git runs the creation', () => {
    const releaseTagState = lookup(NEW);
    expect(
      classifyGitCommand(`git rebase -x "git tag -a v1.2.3 ${COMMIT} -m x" HEAD~1`, {
        releaseTagState,
      }),
    ).toMatch(/git push is allowed only as/);
    expect(releaseTagState).not.toHaveBeenCalled();
  });

  it('go through the hook with the given lookup', () => {
    const input = { tool_name: 'Bash', tool_input: { command: PUSH } };
    expect(evaluate(input, undefined, lookup(CREATED))).toEqual({ blocked: false });
    expect(evaluate(input, undefined, lookup(NEW))).toMatchObject({ blocked: true, kind: 'git' });
  });
});

describe('releaseTagState', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  interface Answer {
    status: number | null;
    stdout: string;
  }

  const ORIGIN_URL = 'git@github.com:fictional-owner/fictional-repo.git';
  const ORIGIN: Answer = { status: 0, stdout: `${ORIGIN_URL}\n` };
  const NOTHING: Answer = { status: 0, stdout: '' };
  const FAILED: Answer = { status: 128, stdout: '' };

  /** A git that answers its three questions as given, and records the calls. */
  function runner(answers: { local?: Answer; origin?: Answer; remote?: Answer }) {
    const calls: { args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }[] = [];
    const runCommand = (
      _command: string,
      args: readonly string[],
      options: { cwd: string; env: NodeJS.ProcessEnv },
    ) => {
      calls.push({ args, ...options });
      if (args.includes('for-each-ref')) return answers.local ?? NOTHING;
      if (args.includes('get-url')) return answers.origin ?? ORIGIN;
      return answers.remote ?? NOTHING;
    };
    return { calls, runCommand };
  }

  it.each([
    [NOTHING, NOTHING, NEW],
    [{ status: 0, stdout: 'tag\n' }, NOTHING, CREATED],
    [{ status: 0, stdout: 'commit\n' }, NOTHING, { local: 'other', onRemote: false }],
    [
      NOTHING,
      { status: 0, stdout: `${COMMIT}\trefs/tags/v1.2.3\n` },
      { local: 'none', onRemote: true },
    ],
  ])('reads %j here and %j on GitHub', (local, remote, expected) => {
    const { runCommand } = runner({ local, remote });
    expect(readTagState('v1.2.3', '/fictional/project', runCommand)).toEqual(expected);
  });

  it('asks for exactly this tag, on the URL origin pushes to, outside the project', () => {
    vi.stubEnv('GH_REPO', 'other/repo');
    const { calls, runCommand } = runner({});
    readTagState('v1.2.3', '/fictional/project', runCommand);
    expect(calls.map(({ args }) => args)).toEqual([
      ['-C', '/fictional/project', 'for-each-ref', '--format=%(objecttype)', 'refs/tags/v1.2.3'],
      ['-C', '/fictional/project', 'remote', 'get-url', '--push', '--all', 'origin'],
      ['ls-remote', '--tags', ORIGIN_URL, 'refs/tags/v1.2.3'],
    ]);
    for (const { cwd, env } of calls) {
      expect(cwd).toMatch(/release-tag-state-/);
      expect(fs.existsSync(cwd)).toBe(false);
      expect(env).not.toHaveProperty('GH_REPO');
      expect(env['GIT_TERMINAL_PROMPT']).toBe('0');
    }
  });

  it.each([
    ['the local tags cannot be read', { local: FAILED }],
    ['origin cannot be read', { origin: { ...ORIGIN, status: 128 } }],
    [
      'origin pushes to two URLs',
      { origin: { status: 0, stdout: `${ORIGIN_URL}\n${ORIGIN_URL}\n` } },
    ],
    ['origin is not on GitHub', { origin: { status: 0, stdout: '/srv/repo.git\n' } }],
    ['GitHub cannot be asked', { remote: FAILED }],
    ['GitHub does not answer in time', { remote: { status: null, stdout: '' } }],
  ])('gives undefined when %s', (_label, answers) => {
    const { runCommand } = runner(answers);
    expect(readTagState('v1.2.3', '/fictional/project', runCommand)).toBeUndefined();
  });

  it('tells annotated, lightweight and missing tags apart in a real repository', () => {
    const repository = fs.mkdtempSync(path.join(os.tmpdir(), 'release-tag-test-'));
    try {
      const git = (...args: string[]) =>
        spawnSync(
          'git',
          ['-c', 'user.name=Fictional', '-c', 'user.email=f@example.test', ...args],
          {
            cwd: repository,
            encoding: 'utf8',
            timeout: 15_000,
          },
        );
      git('init');
      git('commit', '--allow-empty', '--no-gpg-sign', '-m', 'x');
      git('tag', '-a', 'v1.0.0', '--no-sign', '-m', 'x');
      expect(git('tag', '--no-sign', 'v1.0.1').status).toBe(0);
      const { runCommand } = runner({});
      const local = (tag: string) =>
        readTagState(tag, repository, (command, args, options) =>
          args.includes('for-each-ref')
            ? spawnSync(command, args, { timeout: 15_000, ...options, encoding: 'utf8' })
            : runCommand(command, args, options),
        )?.local;
      expect(['v1.0.0', 'v1.0.1', 'v1.0.2'].map(local)).toEqual(['annotated', 'other', 'none']);
    } finally {
      fs.rmSync(repository, { recursive: true, force: true });
    }
  }, 20_000);

  it('answers within the time the hook has', () => {
    const settings = fs.readFileSync(
      new URL('../../../.claude/settings.json', import.meta.url),
      'utf8',
    );
    const seconds = /protect-files-cli[^}]*"timeout": (\d+)/.exec(settings)?.[1];
    expect(3 * TIMEOUT_MS).toBeLessThan(Number(seconds) * 1000);
  });

  it('gives undefined without a project directory', () => {
    const { calls, runCommand } = runner({});
    expect(readTagState('v1.2.3', '', runCommand)).toBeUndefined();
    expect(calls).toEqual([]);
  });
});
