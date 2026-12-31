import fs from 'node:fs';
import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
    '/mingw64/libexec/git-core/git-subtree push --prefix x origin main',
    'git-remote-https origin https://example.test/o/r.git',
    // A git that another git runs: checked too, and it may not push at all.
    'git rebase -x "git push origin +main" HEAD~1',
    'git rebase --exec "git push origin --delete main" HEAD~1',
    'git submodule foreach "git push origin +main"',
    'git submodule foreach git push origin --delete stage/7-access',
    'git rebase -x "git push -u origin stage/7-access" HEAD~1',
    'git log --oneline -1 git push origin --delete stage/7-access',
    // A word that ends in git does not end the push.
    'git push -u origin stage/7-access HEAD:refs/heads/git HEAD:refs/heads/main',
    'git push origin --delete stage/7-access refs/heads/git main',
    // A git inside an option's value.
    'git rebase --exec="git push origin +main" HEAD~1',
    'git rebase -x"git push origin +main" HEAD~1',
    'git rebase --exec="/usr/bin/git send-pack origin main" HEAD~1',
    'git rebase -qx"git push origin +main" HEAD~1',
    'git rebase -kfx"/usr/bin/git push origin +main" HEAD~1',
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

describe('variables that make git run a command', () => {
  it.each([
    'GIT_SEQUENCE_EDITOR="git push origin +main #" git rebase -i HEAD~1',
    'GIT_EDITOR=true git commit --allow-empty',
    'export GIT_SSH_COMMAND=ssh',
    'EDITOR=vi git commit',
    '$env:GIT_PAGER = "less"; git log',
    'printf -v GIT_EDITOR %s%s gi "t push origin +main #"; export GIT_EDITOR; git commit',
    "Set-Item env:GIT_EDITOR 'vi'; git commit",
    'New-Item Env:GIT_SEQUENCE_EDITOR -Value x',
  ])('refuses %s', (command) => {
    expect(classifyGitCommand(command)).toMatch(/makes git run a command/);
  });

  it('refuses naming a variable that points gh elsewhere, also without =', () => {
    expect(classifyGitCommand("Set-Item env:GH_REPO 'o/r'; gh pr list")).toMatch(
      /another repository/,
    );
  });
});

describe('expansions that spell a word', () => {
  it.each([
    "git pu$X'sh' origin +main",
    "git $'\\x70ush' origin +main",
    'git pu$1sh origin +main',
    "gh api -$Y'X' PATCH repos/o/r/git/refs/heads/main -$Y'F' force=true",
    `export GIT_EDI$Y'TOR'=x`,
    `printf -v GIT_EDI$Y'TOR' %s x`,
  ])('refuses %s', (command) => {
    expect(classifyGitCommand(command)).toMatch(/\$ expansion/);
  });

  it('refuses an extglob as the program', () => {
    expect(classifyGitCommand('/usr/bin/@(git) push origin +main')).toMatch(/indirection/);
  });

  it('reads [!x] as the shell does', () => {
    expect(classifyGitCommand('/usr/bin/gi[!x] log')).toBeDefined();
  });
});

describe('a line that pushes or calls git or gh uses plain words only', () => {
  it.each([
    'git `printf push` origin +main',
    'git pu`true`sh origin +main',
    'gh api -`echo X` PATCH repos/o/r/git/refs/heads/main -`echo F` force=true',
    'git pu{s..s}h origin +main',
    'gh api -{X..X} PATCH repos/o/r/git/refs/heads/main',
    "git ('pu'+'sh') origin +main",
    "gh api ('-'+'X') PATCH repos/o/r/git/refs/heads/main",
    "$a='push','origin','+main'; git @a",
    'git @a',
    "printf '\\x67it push origin +main' | sh",
    'echo eA== | base64 -d | bash && git status',
    "node -e 'run()' && git status",
    "/usr/bin/python3 -c 'x' ; gh pr list",
    'touch push && git pu?h origin +main',
    'touch ./-X && gh api -? PATCH repos/o/r/git/refs/heads/main',
    'git pu*h origin +main',
    'command /usr/bin/gi? pu{s..s}h origin +main',
    'exec /usr/bin/g* status',
    'timeout 5 /usr/bin/gi? status',
    'G=/usr/bin/gi; ${G}t status',
    'echo +main | parallel -X git push -u origin stage/7-access',
    'git pu\\sh origin +main',
    'gh api -\\X PATCH repos/o/r/git/refs/heads/main -\\F force=true',
    'touch push && git [p]ush origin +main',
    'gh api [-]X PATCH repos/o/r/git/refs/heads/main',
    'git push -u origin stage/7-acc\u00e9ss',
    // A separator inside quotes is one word to the shell.
    'git push -u origin "stage/x;x" HEAD:refs/heads/main',
    "git push -u origin 'stage/x;x' HEAD:refs/heads/main",
    'git push origin --delete "stage/x;" main',
    'git branch "stage/x|x"',
    'gh api repos/o/r/git/refs/heads/main "--jq=.|." --method PATCH -F force=true',
    'gh api "--jq=.|." graphql -f query=x',
    'git push -u origin "stage/x>y"',
    'git push -u origin "stage/7-access',
    'git push -u "" origin stage/7-access',
    "git push -u origin '' stage/7-access",
  ])('refuses %s', (command) => {
    expect(classifyGitCommand(command)).toBeDefined();
  });

  it.each([
    'git push -u origin stage/7-access',
    "git add -A -- . ':!apps/web/AGENTS.md'",
    'sleep 20; gh pr checks stage/7-access --watch > checks.txt',
    'gh pr create --base main --head stage/7-access --title Stage 7: access --body-file body.md',
    'node scripts/edit.cjs . && pnpm verify',
  ])('still allows %s', (command) => {
    expect(classifyGitCommand(command)).toBeUndefined();
  });
});

describe('wildcards', () => {
  it.each([
    '/usr/bin/gi? push origin +main',
    '/mingw64/bin/gi?.exe push origin +main',
    'g* push origin +main',
    'git rebase -x "/usr/bin/gi? push origin +main" HEAD~1',
    '/usr/bin/g[h] pr merge 5 --admin',
    '/usr/lib/git-core/git-p*sh origin main',
  ])('refuses %s', (command) => {
    expect(classifyGitCommand(command)).toMatch(/wildcard/);
  });

  it.each(['ls src/*.ts', 'rm -f dist/*'])('allows %s', (command) => {
    expect(classifyGitCommand(command)).toBeUndefined();
  });

  it('refuses even a harmless wildcard on a git line, which must use plain words', () => {
    expect(classifyGitCommand('git add docs/*.md')).toMatch(/plain words only/);
  });
});

describe('git configuration that runs a command', () => {
  it.each([
    'git config core.pager "less -R"',
    'git config --global core.editor vim',
    'git config sequence.editor true',
    'git -c core.sshCommand=ssh fetch',
    'git config pager.log cat',
    'git config diff.external x',
    'git config include.path /tmp/x',
    'git -c includeIf.gitdir:/x.path=/tmp/x fetch',
    'git --config-env=core.editor=X commit --allow-empty',
    'git --config-env core.pager=X log',
  ])('refuses %s', (command) => {
    expect(classifyGitCommand(command)).toMatch(/push, remote or alias configuration/);
  });

  it('still allows reading it', () => {
    expect(classifyGitCommand('git config --get core.pager')).toBeUndefined();
  });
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
      ['git', '-C', '/fictional/project', 'remote', 'get-url', '--push', '--all', 'origin'],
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
        '--limit',
        '100',
      ],
    ]);
    // A new empty directory under the temporary one, removed afterwards.
    const [cwd] = new Set(calls.map((call) => call.cwd));
    expect(cwd?.startsWith(os.tmpdir()) === true && cwd !== os.tmpdir()).toBe(true);
    expect(new Set(calls.map((call) => call.cwd)).size).toBe(1);
    expect(fs.existsSync(cwd ?? os.tmpdir())).toBe(false);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('hands git and gh an environment without the variables that point gh elsewhere', () => {
    vi.stubEnv('GH_REPO', 'other/repo');
    vi.stubEnv('GH_TOKEN', 'fictional');
    const { calls, runCommand } = runner({ git: ORIGIN, gh: { status: 0, stdout: '[]' } });
    readPullRequests('stage/7-access', '/fictional/project', runCommand);
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => !('GH_REPO' in call.env) && !('GH_TOKEN' in call.env))).toBe(true);
  });

  it.each([
    ['gh fails', { git: ORIGIN, gh: { status: 1, stdout: '[]' } }],
    ['gh is missing or times out', { git: ORIGIN, gh: { status: null, stdout: '' } }],
    ['gh prints something else', { git: ORIGIN, gh: { status: 0, stdout: 'garbage' } }],
    ['origin cannot be read', { git: { status: 2, stdout: '' } }],
    ['git is missing or times out', { git: { status: null, stdout: '' } }],
    [
      'gh gives a full page',
      {
        git: ORIGIN,
        gh: {
          status: 0,
          stdout: JSON.stringify(
            Array.from({ length: 100 }, () => ({ state: 'MERGED', isCrossRepository: false })),
          ),
        },
      },
    ],
    ['origin is on another host', { git: { status: 0, stdout: 'https://example.test/o/r.git\n' } }],
    [
      'origin carries a user and password',
      { git: { status: 0, stdout: 'https://user:fictional@example.test/o/r.git\n' } },
    ],
    ['origin is a local path', { git: { status: 0, stdout: 'file:///srv/o/r\n' } }],
    ['origin is a Windows path', { git: { status: 0, stdout: 'C:/repos/o/r\n' } }],
    [
      'origin has two push URLs',
      {
        git: {
          status: 0,
          stdout: 'git@github.com:fictional-owner/a.git\ngit@github.com:fictional-owner/b.git\n',
        },
      },
    ],
    ['origin is not a repository URL', { git: { status: 0, stdout: 'nothing\n' } }],
  ])('gives undefined when %s', (_label, answers) => {
    const { calls, runCommand } = runner(answers);
    expect(readPullRequests('stage/7-access', '/fictional/project', runCommand)).toBeUndefined();
    // gh is asked only once origin was read.
    if (!('gh' in answers)) expect(calls.map((call) => call.command)).toEqual(['git']);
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
    ['github-b1:fictional-owner/fictional-repo.git', 'fictional-owner/fictional-repo'],
    ['git@github-b1:fictional-owner/fictional-repo.git', 'fictional-owner/fictional-repo'],
  ])('reads the repository of %s', (url, repository) => {
    expect(repositoryOf(url)).toBe(repository);
  });

  it.each([
    'git@example.test:o/r.git',
    'example.test:o/r.git',
    'someone@github-b1:o/r.git',
    'git@c:/repos/o/r',
    'git@github-b1:/srv/o/r',
  ])('does not take %s for a repository on GitHub', (url) => {
    expect(repositoryOf(url)).toBeUndefined();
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
        gh_repo: 'other/repo',
        GH_ENTERPRISE_TOKEN: 'fictional',
        GH_ENTERPRISE_HOST: 'example.test',
      }),
    ).toEqual({ PATH: '/fictional/bin' });
  });
});
