# 0014. Let Claude open and squash-merge stage pull requests under fixed conditions

- Status: Accepted
- Date: 2026-12-16
- Amended by: docs/adr/0018 (review of the release code before a tag), docs/adr/0030 (deleting a merged stage branch; local cleanup after a merge)
- Amended on 2026-12-31 by the user: Claude may create and push a release tag, each one only after the user confirmed it (Workflow, step 6)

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

| Action                       | Allowed form                                                                                                                                                                                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Push                         | `git push -u origin stage/<name>` (unchanged)                                                                                                                                                              |
| Open the pull request        | `gh pr create --base main --head stage/<name> --title <words> --body-file <file>`. Title words may not start with `-`, so no other flag can be added.                                                      |
| Wait for CI                  | `gh pr checks stage/<name> --watch`. Read-only.                                                                                                                                                            |
| Merge                        | `gh pr merge stage/<name> --squash --delete-branch`, and nothing else: no `--admin`, `--auto`, `--merge` or `--rebase`.                                                                                    |
| Delete a merged stage branch | `git push origin --delete stage/<name>`, one branch, only when its pull request from this repository was merged and none is open (docs/adr/0030).                                                          |
| Create a release tag         | `git tag -a v<major>.<minor>.<patch> <full commit hash> -m <text>`, with one or more `-m`. Only after the user's confirmation (Workflow, step 6), and only when the tag exists neither here nor on GitHub. |
| Push a release tag           | `git push origin v<major>.<minor>.<patch>`, one tag. Only after the same confirmation, and only when the tag exists here as an annotated tag and not on GitHub.                                            |

The following stay refused:

- pushes to `main`;
- force pushes and `+refspec`;
- deleting remote branches in any other way (docs/adr/0030 lists the refused forms);
- every other form of `git tag` that writes (`-f`, `-d`, a lightweight or signed tag, another name, a commit that is not a full hash), and `git update-ref` on tags, and a `git fetch` or `git pull` that can move tags (`--force`, `--prune-tags`, a refspec into the tags); listing tags stays allowed;
- every other push of a tag: `--tags`, `--follow-tags`, `--mirror`, `--force`, `--delete`, a refspec, two tags, a tag that is on GitHub already; and both tag forms when the tags here or on GitHub cannot be read, when another command stands on the same line, or away from the project's root directory;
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
6. Releases (docs/adr/0018) are the user's decision, tag by tag (changed on 2026-12-31; before, only the user created and pushed tags).
   - Before asking, Claude checks by reading only that the commit is on `origin/main`, that its CI run on `main` is green (the release workflow does not check that), and that `pnpm release:check-tag` accepts the tag.
   - When a stage or a release needs a tag, Claude stops, gives the user a short checklist of what to try by hand, and waits.
   - Claude creates and pushes the tag only after the user wrote in the chat to push that exact tag. One confirmation covers one tag name on one commit and never carries over to another. If the commit changes, for example after a fix, Claude names the new commit and waits for a new confirmation.
   - Between creating and pushing the tag, Claude reads its commit (`git rev-list -n 1 v<version>`) and compares it with the confirmed one, since the push names only the tag. If a tag that was never pushed is on another commit, the user removes it.
   - The confirmation is the rule. The guard cannot see it, so a tag command that the guard lets through is not permission to run it.
   - A tag is never moved, deleted or reused. If the release workflow fails, Claude looks for the cause by reading only, reports it, and waits for the user.
   - Claude never creates a GitHub release (`gh release create` stays refused): the release workflow does.
   - Before confirming a tag `v<version>`, the user reviews every change since the last tag to the code the publishing jobs run: `.github/workflows/release.yml`, `tooling/scripts/src/`, the Dockerfiles and the service template, the root `package.json` scripts, `pnpm-lock.yaml` and `pnpm-workspace.yaml`. A tag runs that code with `packages: write` and `contents: write` (docs/adr/0018).
   - A red image gate without a change in the pull request (a new CRITICAL with a fix) counts as a failed CI attempt like any other.

## Consequences

- Stages land without the user's hands on every merge. The user reviews afterwards, from the squash commit and the stage log. The guard gives no protection against a wrong change that passes CI and the reviewers. The three merge conditions and the user's later review are the safeguard.
- The hook cannot check that a pull request's base is `main` at merge time. It relies on three things: pull requests are opened only by the allowed `gh pr create --base main` form, `gh pr edit` is refused, and the `gh pr view` check in workflow step 1. A pull request opened elsewhere, for example in the web UI, is covered only by that check.
- The guard is best effort: a shell can hide a command in ways no pattern finds, for example a script file that runs `gh`. It stops accidents and casual bypasses, not a determined one.
- The merge conditions are a working agreement, not something the hook can check. The hook only limits the form of the commands.
- If the repository gains branch protection (for example on a paid plan), required checks should enforce the CI condition on GitHub's side as well.
- A pushed tag publishes images and cannot be taken back. Between the tag command and that, there is only the user's confirmation and the release workflow's own checks: the commit is on `main`, the versions match, no CRITICAL vulnerability with a fix.
- The two tag forms are verified by `tooling/scripts/test/release-tag-guard.test.ts`.
- Verified by `tooling/scripts/test/git-push-guard.test.ts`. It covers the allowed forms, every refused variant listed above, and the read-only `gh` commands.
