import { describe, expect, it } from 'vitest';
import { classifyGitCommand } from '../src/hooks/git-push-guard.ts';
import { evaluate } from '../src/hooks/protect-files.ts';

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
    expect(classifyGitCommand(command)).toBe('merging pull requests is left to the user');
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
    'gh -R owner/repo pr merge 1',
    'gh api -X PUT repos/owner/repo/pulls/1/merge',
  ])('refuses merging a pull request: %s', (command) => {
    expect(classifyGitCommand(command)).toBe('merging pull requests is left to the user');
  });

  it('allows other gh commands', () => {
    expect(classifyGitCommand('gh pr view 12')).toBeUndefined();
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
