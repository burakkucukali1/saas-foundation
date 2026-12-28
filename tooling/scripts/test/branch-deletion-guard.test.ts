import { describe, expect, it, vi } from 'vitest';
import {
  lookupEnvironment,
  parsePullRequests,
  pullRequestsOf as readPullRequests,
  repositoryOf,
} from '../src/hooks/branch-pull-requests.ts';
import { classifyGitCommand, type BranchPullRequest } from '../src/hooks/git-push-guard.ts';
import { evaluate } from '../src/hooks/protect-files.ts';

// Deleting a merged stage branch (docs/adr/0030): one exact form, one branch, only when its pull
// request from this repository was merged and none is open.

const MERGED: readonly BranchPullRequest[] = [{ state: 'MERGED', isCrossRepository: false }];

/** A lookup that answers `pullRequests` for every branch and records what it was asked. */
function lookup(pullRequests: readonly BranchPullRequest[] | undefined) {
  return vi.fn<(branch: string) => readonly BranchPullRequest[] | undefined>(() => pullRequests);
}

describe('deleting a remote stage branch', () => {
  it('allows `git push origin --delete stage/<name>` when its pull request was merged', () => {
    const pullRequestsOf = lookup(MERGED);
    expect(
      classifyGitCommand('git push origin --delete stage/3-service-template', { pullRequestsOf }),
    ).toBeUndefined();
    expect(pullRequestsOf).toHaveBeenCalledWith('stage/3-service-template');
  });

  it('allows it after an older closed pull request of the same branch, too', () => {
    const pullRequestsOf = lookup([
      { state: 'CLOSED', isCrossRepository: false },
      { state: 'MERGED', isCrossRepository: false },
    ]);
    expect(
      classifyGitCommand('git push origin --delete stage/5-tenancy', { pullRequestsOf }),
    ).toBeUndefined();
  });

  it.each([
    ['no pull request', []],
    ['only a closed pull request', [{ state: 'CLOSED', isCrossRepository: false }]],
    ['only a merged pull request from a fork', [{ state: 'MERGED', isCrossRepository: true }]],
    ['a state written in another case', [{ state: 'merged', isCrossRepository: false }]],
  ])('refuses a branch with %s', (_label, pullRequests: readonly BranchPullRequest[]) => {
    expect(
      classifyGitCommand('git push origin --delete stage/7-access', {
        pullRequestsOf: lookup(pullRequests),
      }),
    ).toMatch(/only after its pull request from this repository was merged/);
  });

  it.each([
    ['an open pull request alone', [{ state: 'OPEN', isCrossRepository: false }]],
    ['an open one after a merged one', [...MERGED, { state: 'OPEN', isCrossRepository: false }]],
    [
      'an open one from a fork after a merged one',
      [...MERGED, { state: 'OPEN', isCrossRepository: true }],
    ],
  ])('refuses a branch with %s', (_label, pullRequests: readonly BranchPullRequest[]) => {
    expect(
      classifyGitCommand('git push origin --delete stage/7-access', {
        pullRequestsOf: lookup(pullRequests),
      }),
    ).toMatch(/open pull request/);
  });

  it('refuses when the pull requests cannot be read, or when no lookup is given', () => {
    expect(
      classifyGitCommand('git push origin --delete stage/7-access', {
        pullRequestsOf: lookup(undefined),
      }),
    ).toMatch(/could not be/);
    expect(classifyGitCommand('git push origin --delete stage/7-access')).toMatch(/could not be/);
  });

  it.each([
    'git push origin --delete main',
    'git push origin --delete refs/heads/main',
    'git push origin --delete dependabot/npm_and_yarn/minor-and-patch-f8939e752d',
    'git push origin --delete feature/x',
    'git push origin --delete refs/heads/stage/7-access',
    'git push origin --delete stage/7-access stage/5-tenancy',
    'git push origin --delete stage/7-access main',
    'git push origin --delete stage/',
    'git push origin --delete stage/Upper',
    'git push origin -d stage/7-access',
    'git push --delete origin stage/7-access',
    'git push origin --delete=stage/7-access',
    'git push origin :stage/7-access',
    'git push origin :refs/heads/stage/7-access',
    'git push origin :main',
    'git push origin --delete v1.0.0',
    'git push origin --delete refs/tags/v1.0.0',
    'git push origin --delete tag v1.0.0',
    'git push --tags origin',
    'git push -f origin --delete stage/7-access',
    'git push origin --delete --force stage/7-access',
    'git push origin --delete +stage/7-access',
    'git push upstream --delete stage/7-access',
    'git push -u origin --delete stage/7-access',
    'git -C . push origin --delete stage/7-access',
    'git push origin --delete stage/7-access --no-verify',
    'git push origin --delete stage/7-access:stage/7-access',
    'git push --prune origin stage/7-access',
    'git push origin --delete stage/7-access \\\nmain',
    'git push origin --delete stage/7-access `\nmain',
    'git push -u origin stage/7-access `\n+main',
    'git push -u origin stage/7-access \\\n+main',
    '/mingw64/libexec/git-core/git-push origin --delete main',
    'git-push origin +main',
    'C:\\Program Files\\Git\\mingw64\\libexec\\git-core\\git-send-pack.exe origin main',
  ])('refuses %s, whatever its pull requests', (command) => {
    const pullRequestsOf = lookup(MERGED);
    expect(classifyGitCommand(command, { pullRequestsOf })).toMatch(/git push is allowed only as/);
    expect(pullRequestsOf).not.toHaveBeenCalled();
  });

  it('refuses the deletion in a command that changes directory, without asking GitHub', () => {
    const pullRequestsOf = lookup(MERGED);
    expect(
      classifyGitCommand('cd .. && git push origin --delete stage/7-access', { pullRequestsOf }),
    ).toMatch(/another repository/);
    expect(pullRequestsOf).not.toHaveBeenCalled();
  });

  it('refuses two deletions in one command line, without asking GitHub', () => {
    const pullRequestsOf = lookup(MERGED);
    expect(
      classifyGitCommand(
        'git push origin --delete stage/7-access && git push origin --delete stage/5-tenancy',
        { pullRequestsOf },
      ),
    ).toMatch(/one stage branch is deleted per command/);
    expect(pullRequestsOf).not.toHaveBeenCalled();
  });

  it('refuses the deletion from outside the project directory, without asking GitHub', () => {
    const pullRequestsOf = lookup(MERGED);
    expect(
      classifyGitCommand('git push origin --delete stage/7-access', {
        insideProject: false,
        pullRequestsOf,
      }),
    ).toMatch(/only from the project directory/);
    expect(pullRequestsOf).not.toHaveBeenCalled();
  });

  it('refuses the deletion through a variable or an alias', () => {
    const pullRequestsOf = lookup(MERGED);
    expect(
      classifyGitCommand('$G push origin --delete stage/7-access', { pullRequestsOf }),
    ).toMatch(/through a variable/);
    expect(
      classifyGitCommand('git -c alias.d=push d origin --delete stage/7-access', {
        pullRequestsOf,
      }),
    ).toMatch(/push, remote or alias configuration/);
    expect(pullRequestsOf).not.toHaveBeenCalled();
  });
});

describe('evaluate with a branch deletion', () => {
  it('asks the given lookup and lets a merged stage branch go', () => {
    const pullRequestsOf = lookup(MERGED);
    expect(
      evaluate(
        { tool_name: 'Bash', tool_input: { command: 'git push origin --delete stage/7-access' } },
        pullRequestsOf,
      ),
    ).toEqual({ blocked: false });
    expect(pullRequestsOf).toHaveBeenCalledWith('stage/7-access');
  });

  it('blocks an unmerged one as a git refusal', () => {
    expect(
      evaluate(
        { tool_name: 'Bash', tool_input: { command: 'git push origin --delete stage/7-access' } },
        lookup([]),
      ),
    ).toMatchObject({ blocked: true, kind: 'git' });
  });
});

describe('parsePullRequests', () => {
  it('reads the states gh prints', () => {
    expect(
      parsePullRequests(
        '[{"state":"MERGED","isCrossRepository":false},{"state":"OPEN","isCrossRepository":true}]',
      ),
    ).toEqual([
      { state: 'MERGED', isCrossRepository: false },
      { state: 'OPEN', isCrossRepository: true },
    ]);
  });

  it('reads an empty list as no pull request', () => {
    expect(parsePullRequests('[]')).toEqual([]);
  });

  it.each(['', 'null', 'not json', '{"state":"MERGED"}', '[{"state":"MERGED"}]'])(
    'gives undefined for output it does not understand: %j',
    (output) => {
      expect(parsePullRequests(output)).toBeUndefined();
    },
  );
});

describe('pullRequestsOf', () => {
  interface Call {
    command: string;
    args: readonly string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
  }

  /** A runner that answers git and gh as given, and records the calls. */
  function runner(answers: {
    git: { status: number | null; stdout: string };
    gh?: { status: number | null; stdout: string };
  }) {
    const calls: Call[] = [];
    const runCommand = (
      command: string,
      args: readonly string[],
      options: { cwd: string; env: NodeJS.ProcessEnv },
    ) => {
      calls.push({ command, args, ...options });
      return command === 'git' ? answers.git : (answers.gh ?? { status: 1, stdout: '' });
    };
    return { calls, runCommand };
  }

  const ORIGIN = { status: 0, stdout: 'github-b1:fictional-owner/fictional-repo.git\n' };

  it('asks gh for every pull request of the branch in the repository origin pushes to', () => {
    const { calls, runCommand } = runner({ git: ORIGIN, gh: { status: 0, stdout: '[]' } });
    expect(readPullRequests('stage/7-access', '/fictional/project', runCommand)).toEqual([]);
    expect(calls.map(({ command, args }) => [command, ...args])).toEqual([
      ['git', '-C', '/fictional/project', 'remote', 'get-url', 'origin'],
      [
        'gh',
        'pr',
        'list',
        '--repo',
        'fictional-owner/fictional-repo',
        '--state',
        'all',
        '--head',
        'stage/7-access',
        '--json',
        'state,isCrossRepository',
      ],
    ]);
    expect(calls.every((call) => call.cwd !== '/fictional/project')).toBe(true);
  });

  it.each([
    ['gh fails', { git: ORIGIN, gh: { status: 1, stdout: '[]' } }],
    ['gh is missing or times out', { git: ORIGIN, gh: { status: null, stdout: '' } }],
    ['gh prints something else', { git: ORIGIN, gh: { status: 0, stdout: 'garbage' } }],
    ['origin cannot be read', { git: { status: 2, stdout: '' } }],
    ['origin is not a repository URL', { git: { status: 0, stdout: 'nothing\n' } }],
  ])('gives undefined when %s', (_label, answers) => {
    const { runCommand } = runner(answers);
    expect(readPullRequests('stage/7-access', '/fictional/project', runCommand)).toBeUndefined();
  });

  it('gives undefined without a project directory, and asks nothing', () => {
    const { calls, runCommand } = runner({ git: ORIGIN });
    expect(readPullRequests('stage/7-access', undefined, runCommand)).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it.each([
    ['git@github.com:fictional-owner/fictional-repo.git', 'fictional-owner/fictional-repo'],
    ['https://github.com/fictional-owner/fictional-repo', 'fictional-owner/fictional-repo'],
    ['https://github.com/fictional-owner/fictional-repo.git/', 'fictional-owner/fictional-repo'],
  ])('reads the repository of %s', (url, repository) => {
    expect(repositoryOf(url)).toBe(repository);
  });

  it('drops the variables that would point gh elsewhere', () => {
    expect(
      lookupEnvironment({
        PATH: '/fictional/bin',
        GH_REPO: 'other/repo',
        GH_HOST: 'example.test',
        GH_TOKEN: 'fictional',
        GITHUB_TOKEN: 'fictional',
        GH_CONFIG_DIR: '/fictional/gh',
      }),
    ).toEqual({ PATH: '/fictional/bin' });
  });
});
