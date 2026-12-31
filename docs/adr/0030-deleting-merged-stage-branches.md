# 0030. Let Claude delete a remote stage branch once its pull request is merged

- Status: Accepted
- Date: 2026-12-28
- Amended by: docs/adr/0014 as changed on 2026-12-31 (the guard also asks git and GitHub about the two release tag forms)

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
   - `gh pr list --repo <origin's owner/name> --state all --head stage/<name> --json
state,isCrossRepository` shows a merged pull request from this repository and no open one,
     not even from a fork.

   The guard (`git-push-guard.ts`) makes that lookup only for this exact form, and only after
   every other check of the command line passed (`branch-pull-requests.ts`). The repository comes
   from `git remote get-url --push origin`, where the push goes (a host other than github.com is
   refused). git and gh run from a new empty directory, gh lists at most 100 (a full page is
   refused), without `GH_REPO`, `GH_HOST`, `GH_TOKEN`, `GITHUB_TOKEN` and `GH_CONFIG_DIR`, with
   a 4 s timeout, so neither a preferred remote (`upstream`), nor a `gh` file in the project, nor
   the environment changes which repository is read. It fails closed: when git or gh fails or
   prints something unexpected, the deletion is refused.

2. **Everything else stays refused**, by the guard and, for the main cases, by deny rules in
   `.claude/settings.json`:
   - `main`, and every branch outside `stage/*` (Dependabot's included);
   - a stage branch with an open pull request, with no pull request, with only closed ones, or
     with only a merged one from a fork;
   - several refs in one command, and two deletions in one command line; `-d`; `--delete`
     before the remote; `--delete=`; a refspec with a colon; `--prune`;
   - `git push origin :ref` in every spelling;
   - tags (`v…`, `refs/tags/…`, `tag v…`, `--tags`);
   - force (`-f`, `--force`, `+ref`), another remote, `-u`, `git -C`, extra flags such as
     `--no-verify`;
   - a deletion in a command that changes directory, from outside the project, through a
     variable, or through a git alias set in the command;
   - a line continued with a backslash or a PowerShell backtick, which the guard now joins as the
     shell does, so a refspec on the next line counts (this also closes the same gap for the push
     form);
   - git's own programs run directly (`git-push`, `git-send-pack`, `git-receive-pack`,
     `git-http-push`, `git-subtree`, `git-remote-*`);
   - a git that another git runs (`git rebase -x "git push …"`, `git submodule foreach`): every
     git of a command is checked, and one after the first may not push at all. Setting a pager,
     an editor, `core.sshCommand`, `core.fsmonitor` or `diff.external` is refused too, as git
     runs those. This was a gap from before this ADR (the guard read only the first git).
3. **After each squash-merge** Claude also deletes the local stage branch (`git branch -d`, which
   - a git inside an option's value (`--exec=git push …`, `-xgit`), and any push word in a
     command that holds a second git; a push is always checked against every word to the end of
     the command, so a refspec such as `refs/heads/git` does not end it;
   - setting a variable that makes git run a command (`GIT_EDITOR`, `GIT_SEQUENCE_EDITOR`,
     `GIT_PAGER`, `GIT_SSH_COMMAND`, `GIT_EXTERNAL_DIFF`, `GIT_ASKPASS`, `GIT_EXEC_PATH`, `EDITOR`,
     `VISUAL`, `PAGER` and the like), and `--config-env` like `-c`;
   - an `origin` that is not one of GitHub's URL forms (`https://github.com/`,
     `ssh://git@github.com/`, `git@github.com:`, an SSH alias): another host, a user or password
     in the URL, a local path.
   - a wildcard that could stand for git, gh or a push program (`gi?`, `/usr/bin/g*`), as the
     program or anywhere in a command line that pushes or calls git or gh; a word that ends in
     git counts for the two-git rule however it starts (`-qxgit`); a variable that makes git run
     a command, or points gh elsewhere, named at all (`export NAME`, `printf -v NAME`,
     `Set-Item env:NAME`); an `origin` with more than one push URL.
   - a `$` expansion anywhere in a git or gh command (`git pu$X'sh'`, `gh api -$Y'X' PATCH`)
     or in a command that sets variables (`export GIT_EDI$Y'TOR'=…`), and an extglob (`@(git)`).
   - **plain words only:** on a command line that pushes, merges or calls git or gh, anything
     with which a shell builds a word at run time is refused: Bash backticks, braces (`{s..s}`),
     parentheses (PowerShell `('pu'+'sh')`), `$`, a word starting with `@` (splatting), and an
     interpreter as a command (`sh`, `bash`, `pwsh`, `node`, `python` and the like). Finding each
     such form one by one did not end (five review rounds), so the rule is structural: the guard
     reads text, and this keeps the text equal to what runs.
     The wildcards `?` and `*` count too (`git pu?h` with a file named `push`). On every line,
     a program whose name the shell builds (`command /usr/bin/gi? …`, `${G}t`) is refused, past
     wrappers such as `command`, `exec` and `timeout`, so running git needs `git` spelled out.
     `parallel` and `rush` count as `xargs` does.
     Since the eighth review round the rule is an allowlist of characters: such a line holds only
     letters, digits, whitespace and `_ . , : / = % # ! ' " < > | & ; ~ ^ + -` (and `@` inside a
     word). A backslash escape (`pu\sh`), a bracket glob (`[p]ush`) and any other character are
     refused.
     A `;`, `|`, `&`, `<`, `>` or line break inside quotes, and an unclosed quote, are refused on
     such a line too: the guard splits a line into commands before it reads quotes, so a quoted
     separator (`"stage/x;x" HEAD:refs/heads/main`) would end a command for the guard and not for
     the shell.
     Empty quotes (`""`, `''`) are refused as well: the shell passes an empty argument that the
     guard would not see.
     refuses an unmerged branch) and runs `git fetch --prune`, so no stale remote reference is left.
4. **Settings:**
   - the deny rule `Bash(git push *--delete*)` gives way to narrower denies: `-d`, `--delete`
     first, two `--delete`s, a Dependabot branch, `refs/…`;
   - `Bash(git push origin --delete stage/*)` and `Bash(git fetch --prune)` are allowed;
   - the PowerShell deny of `--delete` stays, so deletions run in Bash only, like merges.

## Consequences

- The hook's timeout is 30 s (was 10 s), so the lookup's two calls (4 s each at most) and Node's
  start fit well inside it. What Claude Code does when a PreToolUse hook times out was not checked
  in its documentation (unverified); the wide margin is there so it does not come to that.
- Not covered: a git alias the user already has in their own configuration (for example
  `alias.del = push origin --delete`), since the guard sees only the command; and a remote tag
  with the same name as the stage branch, which `--delete stage/<name>` would also match. Stage
  branches have no tags of that name. A script written to a file and then run stays out of the
  guard's sight, as before, and so does a command built where no word of the line names git, gh
  or a push (`echo … | base64 -d | bash`): the real command never appears in the text. The
  permission prompt and auto mode's check remain for those. Also accepted, in the same class: a program
  name built from wildcards behind a launcher the guard does not know, or a wrapper flag's value
  (`winpty /usr/bin/gi? …`, `exec -a x /usr/bin/gi? …`), when nothing on the line names git or
  push. Also accepted: a local tag named
  like the stage branch, which `git push -u origin stage/<name>` would push instead (Claude does
  not tag stage branches).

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
