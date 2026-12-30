# 0014. Let Claude open and squash-merge stage pull requests under fixed conditions

- Status: Accepted
- Date: 2026-12-16
- Amended by: docs/adr/0018 (releases are the user's; review of the release code before a tag), docs/adr/0030 (deleting a merged stage branch; local cleanup after a merge)

## Context

Until now, Claude Code could push a stage branch (`git push -u origin stage/<name>`). The user opened, reviewed and merged every pull request. The repository is on GitHub Free and has no branch protection (Stage 0 decision). So the local rules are the only guard for `main`:

- the PreToolUse hook (`tooling/scripts/src/hooks/git-push-guard.ts`);
- the permission rules in `.claude/settings.json`;
- the working agreements in `CLAUDE.md`.

The user now wants stages to move on without waiting for them on every merge. They still want a stop at real decisions and at repeated CI failures.

## Decision

Claude may open a stage branch's pull request into `main`, wait for CI, and squash-merge it. It may merge only if **all** of these hold:

1. Every CI job succeeded.
2. Every reviewer agent ran to completion. A reviewer cut off by a rate limit or any other limit counts as not run.
3. No critical or high finding is left open.

Exact forms. Everything else stays refused by the hook, and the main cases by deny rules too:

| Action                       | Allowed form                                                                                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Push                         | `git push -u origin stage/<name>` (unchanged)                                                                                                         |
| Open the pull request        | `gh pr create --base main --head stage/<name> --title <words> --body-file <file>`. Title words may not start with `-`, so no other flag can be added. |
| Wait for CI                  | `gh pr checks stage/<name> --watch`. Read-only.                                                                                                       |
| Merge                        | `gh pr merge stage/<name> --squash --delete-branch`, and nothing else: no `--admin`, `--auto`, `--merge` or `--rebase`.                               |
| Delete a merged stage branch | `git push origin --delete stage/<name>`, one branch, only when its pull request from this repository was merged and none is open (docs/adr/0030).     |

The following stay refused:

- pushes to `main`;
- force pushes and `+refspec`;
- deleting remote branches in any other way (docs/adr/0030 lists the refused forms);
- other pull request changes (`edit`, `close`, `reopen`, `review`, `comment`, `ready`);
- `gh` with `-R`/`--repo`/`--hostname`, and setting `GH_REPO`, `GH_HOST`, `GH_TOKEN`, `GITHUB_TOKEN`, `GIT_DIR` or `GIT_WORK_TREE`;
- changing the remotes (`git remote add`, `set-url`, `rename`, `git config remote.<name>.url`);
- a push, pull request or merge in a command that also changes directory (`cd`, `pushd`, `Set-Location`), or from a working directory outside the project (the hook compares its input's `cwd` with `CLAUDE_PROJECT_DIR`);
- `gh api` with any method but GET, with a body (`-f`, `-F`, `--field`, `--raw-field`, `--input`, which make gh use POST), or on `graphql`;
- merging through the REST or GraphQL API;
- every other `gh` command unless it is known to read. The read-only allowlist: `pr view|list|status|checks|diff`, `run view|list|watch`, `workflow view|list`, `issue view|list|status`, `repo view`, `release view|list`, `auth status`, `--version` and `help`. So `gh alias`, `gh repo edit|delete|set-default`, `gh secret`, `gh workflow run` and `gh run rerun` are refused;
- git or gh run through a variable (`$G pr merge`).

- `gh api` flags combined into one short-flag group (`-iXPATCH`, `-iFsha=...`), and a second method flag after `-X GET`;
- shell indirection in any command that mentions git, gh, push, merge, the API or remotes: command substitution (`$(`), `${`, brace expansion (`{git,push}`), globs inside a word (`gi[t]`), function definitions, `alias`, `eval`, `xargs`, PowerShell `& (...)`, `iex`, `Invoke-Expression`, `Set-Alias`;
- writing or reading `.git/config`, `.git/config.worktree`, `.git/hooks/**`, `~/.gitconfig` and `~/.config/git/config` with any tool, and `git config core.hooksPath`, since they could redirect the allowed push;
- `gh auth status --show-token`, which would print the token.

Quotes, backticks and backslashes are removed before matching, so `g''h`, ``g`h`` and `g\h` read as `gh`.

The PR and merge commands are allowed in Bash only; their PowerShell forms stay denied.

**Workflow:**

1. Before merging, Claude confirms with `gh pr view stage/<name> --json baseRefName,headRefName,isCrossRepository` that the base is `main` and that the pull request does not come from a fork.
2. After a merge, Claude runs `git switch main` and `git pull`, deletes the local stage branch (`git branch -d`), and runs `git fetch --prune` (docs/adr/0030). Then it waits for the CI run on `main` (added on 2026-12-30: a run on `main` had failed unnoticed after its pull request's run passed):
   - It finds the run of the merge commit with `gh run list` and reads its result with `gh run view`. Both only read.
   - It reports the run's link and result in its report of the stage to the user. The stage log cannot hold them, since it lands with the merge.
   - If the run is green, it starts the next stage as planned.
   - A cancelled run is neither green nor red: a later push to `main` cancels the run before it (`concurrency` in `ci.yml`). Claude then waits for the run of the latest commit on `main`, which contains this merge too, and that result counts. If no later run exists, it reports the cancelled run to the user and waits.
   - If the run is red, it stops all other work, looks for the cause by reading only, and reports to the user. It does not run it again (`gh run rerun` stays refused) and, unlike in step 4, does not start a fix by itself.
3. Claude appends a short summary of each stage to `docs/stage-log.md`: what changed, decisions taken, what is deferred. The summary goes into the stage's own pull request, so it lands with the merge, because `main` is never written directly.
4. When CI is red on a pull request, Claude reads the failed logs and fixes the cause. After two failed attempts it stops and waits for the user.
5. Claude also stops and waits when a step needs a task only the user can do, or a decision that cannot be undone.
6. Releases (docs/adr/0018) are the user's.
   - Claude never pushes or creates a tag and never creates a GitHub release; the guard allows no tag refspec, and `gh release create` writes.
   - Before pushing a tag `v<version>` on `main`, the user reviews every change since the last tag to the code the publishing jobs run: `.github/workflows/release.yml`, `tooling/scripts/src/`, the Dockerfiles and the service template, the root `package.json` scripts, `pnpm-lock.yaml` and `pnpm-workspace.yaml`. A tag runs that code with `packages: write` and `contents: write` (docs/adr/0018).
   - A red image gate without a change in the pull request (a new CRITICAL with a fix) counts as a failed CI attempt like any other.

## Consequences

- Stages land without the user's hands on every merge. The user reviews afterwards, from the squash commit and the stage log. The guard gives no protection against a wrong change that passes CI and the reviewers. The three merge conditions and the user's later review are the safeguard.
- The hook cannot check that a pull request's base is `main` at merge time. It relies on three things: pull requests are opened only by the allowed `gh pr create --base main` form, `gh pr edit` is refused, and the `gh pr view` check in workflow step 1. A pull request opened elsewhere, for example in the web UI, is covered only by that check.
- The guard is best effort: a shell can hide a command in ways no pattern finds, for example a script file that runs `gh`. It stops accidents and casual bypasses, not a determined one.
- The merge conditions are a working agreement, not something the hook can check. The hook only limits the form of the commands.
- If the repository gains branch protection (for example on a paid plan), required checks should enforce the CI condition on GitHub's side as well.
- Verified by `tooling/scripts/test/git-push-guard.test.ts`. It covers the allowed forms, every refused variant listed above, and the read-only `gh` commands.
