import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyGitCommand } from '../src/hooks/git-push-guard.ts';
import { evaluate, isInside } from '../src/hooks/protect-files.ts';

describe('classifyGitCommand', () => {
  it.each([
    'git push -u origin stage/2-backend-core',
    'git push --set-upstream origin stage/3-frontend',
    'git push origin stage/2-backend-core',
    'git status && git push -u origin stage/2-backend-core',
  ])('allows pushing a stage branch: %s', (command) => {
    expect(classifyGitCommand(command)).toBeUndefined();
  });

  it.each([
    'git status',
    'git commit -m "push the stage branch later"',
    'git log --grep push',
    'git merge --ff-only stage/1-local-infra',
    'git branch -D stage/1-local-infra',
    'pnpm verify',
  ])('ignores commands that do not push or merge: %s', (command) => {
    expect(classifyGitCommand(command)).toBeUndefined();
  });

  it.each([
    'git push',
    'git push origin main',
    'git push origin HEAD:main',
    'git push origin HEAD:refs/heads/main',
    'git push -f origin stage/2-backend-core',
    'git push -uf origin stage/2-backend-core',
    'git push --force-with-lease origin stage/2-backend-core',
    'git push origin +stage/2-backend-core',
    'git push origin :stage/2-backend-core',
    'git push --delete origin stage/2-backend-core',
    'git push --mirror origin',
    'git push --all origin',
    'git push --tags origin',
    'git push origin stage/2-backend-core main',
    'git push upstream stage/2-backend-core',
    'git -C . push --force origin stage/2-backend-core',
    'env GIT_TRACE=1 git push -f origin stage/x',
    '/usr/bin/git push origin main',
    'git.exe push origin main',
    'git status; git push origin main',
    'sh -c "git push --force origin main"',
    'echo $(git push origin main)',
    'git send-pack origin main',
    'git subtree push --prefix=x origin main',
  ])('refuses %s', (command) => {
    expect(classifyGitCommand(command)).toMatch(/git push is allowed only as/);
  });

  it.each([
    'git config remote.origin.push +refs/heads/stage/x:refs/heads/main',
    'git config remote.origin.mirror true',
    'git config --global alias.p "push -f"',
    'git -c alias.p=push p origin main',
    'git config url.git@example.test:.pushInsteadOf origin',
    'git config push.default matching',
    'git config core.hooksPath /tmp/hooks',
    'git -c push.default=current push',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.push git push -u origin stage/x',
  ])('refuses configuration that would redirect the allowed push: %s', (command) => {
    expect(classifyGitCommand(command)).toBeDefined();
  });

  it.each([
    'git config user.name Fictional',
    'git config --get remote.origin.url',
    'gh api repos/owner/repo/pulls',
    'gh pr view 12',
  ])('allows harmless config and read-only gh calls: %s', (command) => {
    expect(classifyGitCommand(command)).toBeUndefined();
  });

  it.each([
    "gh api graphql -f query='mutation{mergePullRequest(input:{}){clientMutationId}}'",
    "gh api graphql -f query='mutation{enablePullRequestAutoMerge(input:{}){clientMutationId}}'",
  ])('refuses merging through the GraphQL API: %s', (command) => {
    expect(classifyGitCommand(command)).toMatch(/may be merged only as/);
  });

  it.each([
    'gh api -X DELETE repos/owner/repo/rulesets/1',
    'gh api --method PUT repos/owner/repo/branches/main/protection',
    'gh api --method=PATCH repos/owner/repo',
    'gh api -XPOST repos/owner/repo/issues',
    'gh api repos/owner/repo/rulesets',
  ])('refuses changing GitHub settings or data through gh api: %s', (command) => {
    expect(classifyGitCommand(command)).toBe(
      'changing GitHub settings or data through gh api is left to the user',
    );
  });

  it.each([
    'gh pr merge 12',
    'gh pr merge --squash 12',
    'gh api -X PUT repos/owner/repo/pulls/1/merge',
    'gh pr merge stage/7-access --squash',
    'gh pr merge stage/7-access --merge --delete-branch',
    'gh pr merge stage/7-access --squash --delete-branch --admin',
    'gh pr merge stage/7-access --squash --delete-branch --auto',
    'gh pr merge main --squash --delete-branch',
    'gh pr merge feature/x --squash --delete-branch',
  ])('refuses merging a pull request in any other form: %s', (command) => {
    expect(classifyGitCommand(command)).toMatch(/may be merged only as/);
  });

  it.each([
    'gh pr merge stage/7-access --squash --delete-branch',
    'git switch main && gh pr merge stage/7-access --squash --delete-branch',
  ])('allows squash-merging a stage branch: %s', (command) => {
    expect(classifyGitCommand(command)).toBeUndefined();
  });

  it.each([
    'gh pr create --base main --head stage/7-access --title Stage 7: access --body-file C:/tmp/pr.md',
    'gh pr create --base main --head stage/7-access --title "Stage 7, access" --body-file pr.md',
  ])('allows opening a pull request from a stage branch into main: %s', (command) => {
    expect(classifyGitCommand(command)).toBeUndefined();
  });

  it.each([
    'gh pr create --fill',
    'gh pr create --base release --head stage/7-access --title x --body-file pr.md',
    'gh pr create --base main --head feature/x --title x --body-file pr.md',
    'gh pr create --base main --head stage/7-access --title x --base other --body-file pr.md',
    'gh pr create --base main --head stage/7-access --title x --repo other/repo --body-file pr.md',
    'gh pr create --base main --head stage/7-access --title x --body-file pr.md --draft',
    'gh pr create --base main --head stage/7-access --body-file pr.md',
  ])('refuses opening a pull request in any other form: %s', (command) => {
    expect(classifyGitCommand(command)).toMatch(/may be opened only as|another repository/);
  });

  it.each([
    'gh pr close 12',
    'gh pr edit 12 --base other',
    'gh pr reopen 12',
    'gh pr review 12 --approve',
    'gh pr comment 12 --body hi',
    'gh pr ready 12',
  ])('refuses every other pull request change: %s', (command) => {
    expect(classifyGitCommand(command)).toBe(
      'changing a pull request in any other way is left to the user',
    );
  });

  it.each([
    'gh pr view 12',
    'gh pr checks stage/7-access --watch',
    'gh pr view 8 --json state,mergedAt,headRefName,baseRefName',
    'gh pr view stage/a --json baseRefName,headRefName,isCrossRepository',
    'gh pr list --head stage/7-access',
    'gh run view 1 --log-failed',
    // The check of the run on main after a merge (docs/adr/0014, workflow step 2).
    'gh run list --branch main --limit 1 --json databaseId,headSha,status,url',
    'gh run view 1 --json conclusion,headSha,url',
  ])('allows reading gh commands: %s', (command) => {
    expect(classifyGitCommand(command)).toBeUndefined();
  });
});

describe('classifyGitCommand against ways around the allowlist', () => {
  it.each([
    "gh api graphql -f query='mutation{createCommitOnBranch(input:{}){commit{oid}}}'",
    'gh api graphql -f query=query{viewer{login}}',
    'gh api repos/owner/repo/git/refs -f ref=refs/heads/main -f sha=0',
    'gh api repos/owner/repo/issues -F title=x',
    'gh api repos/owner/repo/git/refs/heads/main --input body.json',
    'gh api repos/owner/repo/pulls/1 --raw-field base=other',
    'gh api repos/owner/repo/pulls/1 --field base=other',
  ])('refuses gh api calls that send a body or use GraphQL: %s', (command) => {
    expect(classifyGitCommand(command)).toBe(
      'changing GitHub settings or data through gh api is left to the user',
    );
  });

  it.each([
    "g''h pr merge 5 --admin",
    'g""it push origin main',
    'g`h pr merge 5 --admin',
    'g\\h pr merge 5 --admin',
    'echo `git push origin main`',
  ])('sees through quotes and escapes: %s', (command) => {
    expect(classifyGitCommand(command)).toBeDefined();
  });

  it.each([
    'gh alias set m "pr merge 1 --admin"',
    'gh alias import aliases.yml',
    'gh repo edit --default-branch other',
    'gh repo delete owner/repo --yes',
    'gh repo set-default other/repo',
    'gh workflow run ci.yml',
    'gh secret set NAME',
    'gh run rerun 1',
    'gh run rerun 1 --failed',
    'gh run cancel 1',
    'gh run delete 1',
    'gh release create v1',
    'gh m',
  ])('refuses every other gh command that is not known to read: %s', (command) => {
    expect(classifyGitCommand(command)).toBe(
      'this gh command changes GitHub, which is left to the user',
    );
  });

  it.each([
    'gh -R owner/repo pr merge 1',
    'gh -R other/repo pr merge stage/7-access --squash --delete-branch',
    'gh -R other/repo pr create --base main --head stage/7-access --title x --body-file pr.md',
    'gh pr view 1 --repo other/repo',
    'GH_REPO=other/repo gh pr merge stage/a --squash --delete-branch',
    'export GH_REPO=other/repo',
    '$env:GH_REPO = "other/repo"',
    '$env:GH_REPO="other/repo"; gh pr merge stage/a --squash --delete-branch',
    'set GH_HOST=example.test',
    'cd ../other && gh pr create --base main --head stage/a --title x --body-file pr.md',
    'Set-Location ../other; gh pr merge stage/a --squash --delete-branch',
    'cd ../other && git push -u origin stage/a',
    'git --git-dir=../other/.git push -u origin stage/a',
    'env -C ../other git push -u origin stage/a',
    'env --chdir=../other git push -u origin stage/a',
    'command cd ../other && git push -u origin stage/a',
    'builtin cd ../other && git push -u origin stage/a',
  ])('refuses pointing gh or git at another repository or directory: %s', (command) => {
    expect(classifyGitCommand(command)).toBeDefined();
  });

  it.each([
    'git remote set-url origin git@example.test:other/repo.git',
    'git remote add other git@example.test:other/repo.git',
    'git config remote.origin.url git@example.test:other/repo.git',
  ])('refuses changing the remotes: %s', (command) => {
    expect(classifyGitCommand(command)).toBeDefined();
  });

  it.each(['G=gh; $G pr merge 1 --admin', '$GIT push origin main', '${GH} api -X POST x'])(
    'refuses git or gh run through a variable: %s',
    (command) => {
      expect(classifyGitCommand(command)).toBeDefined();
    },
  );

  it.each([
    'gh pr merge stage/a --squash --delete-branch',
    'gh pr create --base main --head stage/a --title x --body-file pr.md',
    'git push -u origin stage/a',
  ])('refuses the allowed writes outside the project directory: %s', (command) => {
    expect(classifyGitCommand(command, { insideProject: false })).toBe(
      'pushing, opening and merging run only from the project directory',
    );
  });

  it.each([
    'git remote -v',
    'git config --get remote.origin.url',
    'gh run view 1 --log-failed',
    'gh run watch 1',
    'gh auth status',
    'gh api repos/owner/repo/pulls -X GET',
    'gh --version',
    'git log --oneline -1',
  ])('still allows reading: %s', (command) => {
    expect(classifyGitCommand(command, { insideProject: false })).toBeUndefined();
  });
});

describe('classifyGitCommand against shell indirection and combined flags', () => {
  it.each([
    'gh api -iXPATCH repos/o/r/git/refs/heads/main -iFsha=0 -iFforce=true',
    'gh api -iXDELETE repos/o/r/git/refs/heads/stage/x',
    'gh api repos/o/r/pulls -X GET -X POST',
    'gh api repos/o/r/pulls --method=GET --method=POST',
    'gh api repos/o/r/issues -iftitle=x',
  ])('refuses combined or repeated gh api method and body flags: %s', (command) => {
    expect(classifyGitCommand(command)).toBe(
      'changing GitHub settings or data through gh api is left to the user',
    );
  });

  it.each([
    'gi$()t push origin main',
    '{git,push,origin,main}',
    '/usr/bin/gi[t] push origin main',
    'alias x=git; x push origin main',
    'f(){ git "$@"; }; f push origin main',
    "& ('gi'+'t') push origin main",
    "iex 'g' + 'it push origin main'",
    'eval "$CMD push origin main"',
    'echo push | xargs git',
    ". ('gi'+'t') push origin main",
  ])('refuses shell indirection around git or gh: %s', (command) => {
    expect(classifyGitCommand(command)).toBeDefined();
  });

  it.each(['gh auth status --show-token', 'gh auth status -t', 'gh auth status --show-token=true'])(
    'refuses printing the token: %s',
    (command) => {
      expect(classifyGitCommand(command)).toBe('printing a token is refused');
    },
  );

  it('refuses an attached repository flag', () => {
    expect(classifyGitCommand('gh pr view 1 -Rother/repo')).toMatch(/another repository/);
  });

  it.each([
    'gh api repos/o/r/pulls -X GET',
    'gh api repos/o/r/pulls --method=GET',
    'gh api repos/o/r/pulls --paginate',
    'pnpm verify',
    'git log --oneline -3',
  ])('still allows: %s', (command) => {
    expect(classifyGitCommand(command)).toBeUndefined();
  });
});

describe('evaluate with git configuration files', () => {
  it.each([
    ['Edit', { file_path: 'C:/work/repo/.git/config' }],
    ['Write', { file_path: '/work/repo/.git/hooks/pre-push' }],
    ['Bash', { command: 'echo x >> .git/config' }],
    ['Edit', { file_path: 'C:/Users/someone/.gitconfig' }],
    ['Write', { file_path: '/home/someone/.config/git/config' }],
    ['Edit', { file_path: '/work/repo/.git/config.worktree' }],
    ['Edit', { file_path: '/work/repo/.git/worktrees/x/config.worktree' }],
    ['Write', { file_path: '/work/repo/.git/modules/lib/config' }],
    ['Edit', { file_path: 'C:/Program Files/Git/etc/gitconfig' }],
  ])('blocks %s on .git/config and .git/hooks', (tool, toolInput) => {
    expect(evaluate({ tool_name: tool, tool_input: toolInput })).toMatchObject({ blocked: true });
  });

  it('lets other files under .git alone', () => {
    expect(
      evaluate({ tool_name: 'Read', tool_input: { file_path: '/work/repo/.git/HEAD' } }),
    ).toEqual({ blocked: false });
  });
});

describe('classifyGitCommand: every refused target and every read-only command', () => {
  it.each([
    'GH_TOKEN=x gh pr view 1',
    'export GITHUB_TOKEN=x',
    'GIT_DIR=../o/.git git push -u origin stage/a',
    'GIT_WORK_TREE=../o git status',
    'gh --hostname example.test pr view 1',
  ])('refuses %s', (command) => {
    expect(classifyGitCommand(command)).toMatch(/another repository/);
  });

  it.each([
    'gh pr status',
    'gh pr diff 1',
    'gh workflow view ci.yml',
    'gh workflow list',
    'gh issue view 1',
    'gh issue list',
    'gh issue status',
    'gh repo view',
    'gh release view v1',
    'gh release list',
    'gh help',
  ])('allows the read-only %s', (command) => {
    expect(classifyGitCommand(command)).toBeUndefined();
  });

  it('refuses renaming a remote', () => {
    expect(classifyGitCommand('git remote rename origin old')).toBe(
      'changing the remotes is left to the user',
    );
  });

  it('refuses a pull request body read from standard input', () => {
    expect(
      classifyGitCommand('gh pr create --base main --head stage/a --title x --body-file -'),
    ).toMatch(/may be opened only as/);
  });
});

describe('evaluate with reads of git configuration and the working directory', () => {
  it.each([
    ['Read', { file_path: '/work/repo/.git/config' }],
    ['Read', { file_path: 'C:/Users/someone/.gitconfig' }],
    ['Grep', { path: '/work/repo/.git/hooks' }],
  ])('blocks %s of git configuration', (tool, toolInput) => {
    expect(evaluate({ tool_name: tool, tool_input: toolInput })).toMatchObject({ blocked: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('blocks the allowed push from a directory outside the project', () => {
    vi.stubEnv('CLAUDE_PROJECT_DIR', 'C:/Work/repo');
    const push = { command: 'git push -u origin stage/a' };
    expect(evaluate({ tool_name: 'Bash', tool_input: push, cwd: 'C:/Work/other' })).toMatchObject({
      blocked: true,
      kind: 'git',
    });
    expect(evaluate({ tool_name: 'Bash', tool_input: push, cwd: 'C:/Work/repo' })).toEqual({
      blocked: false,
    });
  });
});

describe('isInside', () => {
  it.each([
    ['C:\\Work\\repo', 'C:\\Work\\repo', true],
    ['/c/Work/repo/packages', 'C:\\Work\\repo', true],
    ['c:/work/repo', 'C:\\Work\\repo\\', true],
    ['C:\\Work\\other', 'C:\\Work\\repo', false],
    ['C:\\Work\\repo-two', 'C:\\Work\\repo', false],
    [undefined, 'C:\\Work\\repo', true],
  ])('says whether %s is inside %s', (cwd, project, expected) => {
    expect(isInside(cwd, project)).toBe(expected);
  });
});

describe('evaluate with Bash commands that push', () => {
  it('blocks a force push and marks it as a git refusal', () => {
    expect(
      evaluate({ tool_name: 'Bash', tool_input: { command: 'git push -f origin main' } }),
    ).toMatchObject({ blocked: true, kind: 'git' });
  });

  it('blocks a PowerShell push to main like a Bash one', () => {
    expect(
      evaluate({
        tool_name: 'PowerShell',
        tool_input: { command: 'git push origin main --force' },
      }),
    ).toMatchObject({ blocked: true, kind: 'git' });
  });

  it('blocks a PowerShell command that reads .env', () => {
    expect(
      evaluate({ tool_name: 'PowerShell', tool_input: { command: 'Get-Content .env' } }),
    ).toMatchObject({ blocked: true, kind: 'secret' });
  });

  it('lets the stage branch push through', () => {
    expect(
      evaluate({
        tool_name: 'Bash',
        tool_input: { command: 'git push -u origin stage/2-backend-core' },
      }),
    ).toEqual({ blocked: false });
  });
});
