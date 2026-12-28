import { describe, expect, it, vi } from 'vitest';
import { parsePullRequests } from '../src/hooks/branch-pull-requests.ts';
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
  ])('refuses a branch with %s', (_label, pullRequests: readonly BranchPullRequest[]) => {
    expect(
      classifyGitCommand('git push origin --delete stage/7-access', {
        pullRequestsOf: lookup(pullRequests),
      }),
    ).toMatch(/only after its pull request from this repository was merged/);
  });

  it('refuses a branch with an open pull request, even after a merged one', () => {
    const pullRequestsOf = lookup([...MERGED, { state: 'OPEN', isCrossRepository: false }]);
    expect(
      classifyGitCommand('git push origin --delete stage/7-access', { pullRequestsOf }),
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
  ])('refuses %s, whatever its pull requests', (command) => {
    const pullRequestsOf = lookup(MERGED);
    expect(classifyGitCommand(command, { pullRequestsOf })).toMatch(/git push is allowed only as/);
    expect(pullRequestsOf).not.toHaveBeenCalled();
  });

  it('refuses the deletion in a command that changes directory', () => {
    expect(
      classifyGitCommand('cd .. && git push origin --delete stage/7-access', {
        pullRequestsOf: lookup(MERGED),
      }),
    ).toMatch(/another repository/);
  });

  it('refuses the deletion from outside the project directory', () => {
    expect(
      classifyGitCommand('git push origin --delete stage/7-access', {
        insideProject: false,
        pullRequestsOf: lookup(MERGED),
      }),
    ).toMatch(/only from the project directory/);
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
    ).toBeDefined();
  });
});

describe('evaluate with a branch deletion', () => {
  it('asks the given lookup and lets a merged stage branch go', () => {
    expect(
      evaluate(
        { tool_name: 'Bash', tool_input: { command: 'git push origin --delete stage/7-access' } },
        lookup(MERGED),
      ),
    ).toEqual({ blocked: false });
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

  it.each(['', 'not json', '{"state":"MERGED"}', '[{"state":"MERGED"}]'])(
    'gives undefined for output it does not understand: %j',
    (output) => {
      expect(parsePullRequests(output)).toBeUndefined();
    },
  );
});
