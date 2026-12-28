# 0030. Let Claude delete a remote stage branch once its pull request is merged

- Status: Accepted
- Date: 2026-12-28

## Context

ADR 0014 lets Claude delete a remote branch only through `gh pr merge … --delete-branch`. Three
stage branches from before that rule (`stage/3-service-template`, `stage/5-tenancy`,
`stage/7-access`) stayed on GitHub after their merges, and local clones kept stale references to
branches that are gone. The user now allows Claude to delete remote `stage/*` branches that are
already merged, and nothing else.

## Decision

1. **One more allowed form:** `git push origin --delete stage/<name>`. It is accepted only when:
   - the command is exactly that: one branch, by its short name (no `refs/heads/`), no other flag,
     no other remote;
   - `gh pr list --state all --head stage/<name> --json state,isCrossRepository` shows a merged
     pull request from this repository and no open one.

   The guard (`git-push-guard.ts`) makes that lookup only for this exact form
   (`branch-pull-requests.ts`, from the project directory, 8 s timeout). It fails closed: when gh
   fails or prints something unexpected, the deletion is refused.

2. **Everything else stays refused**, by the guard and, for the main cases, by deny rules in
   `.claude/settings.json`:
   - `main`, and every branch outside `stage/*` (Dependabot's included);
   - a stage branch with an open pull request, with no pull request, with only closed ones, or
     with only a merged one from a fork;
   - several refs in one command; `-d`; `--delete` before the remote; `--delete=`;
   - `git push origin :ref` in every spelling;
   - tags (`v…`, `refs/tags/…`, `tag v…`, `--tags`);
   - force (`-f`, `--force`, `+ref`), another remote, `-u`, `git -C`, extra flags such as
     `--no-verify`;
   - a deletion in a command that changes directory, from outside the project, or through a
     variable or alias.
3. **After each squash-merge** Claude also deletes the local stage branch (`git branch -d`, which
   refuses an unmerged branch) and runs `git fetch --prune`, so no stale remote reference is left.
4. **Settings:**
   - the deny rule `Bash(git push *--delete*)` gives way to narrower denies: `-d`, `--delete`
     first, two `--delete`s, a Dependabot branch, `refs/…`;
   - `Bash(git push origin --delete stage/*)` and `Bash(git fetch --prune)` are allowed;
   - the PowerShell deny of `--delete` stays, so deletions run in Bash only, like merges.

## Consequences

- Leftover merged stage branches can be cleaned up without the user, and nothing that is still in
  review can be.
- The guard now runs `gh` for one form of command. That makes the hook depend on gh and the
  network for that form only; every other command is classified as before, without I/O.
- `gh pr list --head` matches by branch name. A branch name reused after its merge, with a new open
  pull request, is protected by the open-pull-request rule. A new branch with the old name and no
  pull request yet would be deletable while the old merged one is listed. Stage names carry a new
  number, so this is unlikely; the guard cannot tell the two apart.
- The deny rules are glob patterns and cannot say "only merged". The guard is the real check, as
  for the other forms (ADR 0014: best effort).

## Verification

- `tooling/scripts/test/branch-deletion-guard.test.ts`:
  - the allowed form with a merged pull request, and with an older closed one;
  - refused: no pull request, only closed, only merged from a fork, an open one next to a merged
    one, an unreadable lookup and no lookup;
  - every refused form of decision 2, each with a lookup that would allow it, which is never
    asked;
  - `evaluate` with the lookup, and `parsePullRequests` on gh's output and on output it does not
    understand.
- The tests fail when the guard stops requiring a merged pull request (checked).
- The existing `git-push-guard.test.ts` cases (`git push origin :stage/…`, `git push --delete
origin …`) still pass.
