# CLAUDE.md

Reusable SaaS foundation (Phase 1). Products are started by **copying** this repo (docs/adr/0003). No product-specific code here: no ERP vocabulary.

## Handbook

The handbook explains setup, the stack, the architecture and how to extend the foundation: [docs/README.md](docs/README.md). Every command is listed in [docs/running-and-checking.md](docs/running-and-checking.md#every-pnpm-command); the layout and the layer rules are in [docs/architecture.md](docs/architecture.md).

## Checks to run

- `pnpm verify` — must pass before any task is done.
- `pnpm test:integration` (Docker) — after changes to `packages/db`, `packages/auth`, `packages/testing`, `apps/web` or `infra/`.
- `pnpm web:e2e` — after changes to `apps/web`, `packages/auth`, `packages/web-core`, `packages/telemetry`, `packages/http`, `packages/authz`, the services, the Keycloak realm or `infra/`.
- `pnpm ui:test` — after changes to `packages/ui` or `packages/design-tokens`. The theme is `packages/design-tokens/tokens.json` only; `theme/no-literal-styles` bans literal styles in components.
- `pnpm images:scan` — after changes to Dockerfiles, `services/` dependencies or `tooling/scripts/src/ci`.
- `pnpm copy:drill` — proves the copy-and-rename workflow (with `project:remove-sample` and `service:new`) end to end.
- Change `tooling/service-template` and `examples/sample` together (`pnpm check:template`).
- Never run `docker compose` directly; use `pnpm infra:*`. Never read `.env` (scripts and tests do).
- Keep the handbook in `docs/` in step when a change alters a command, port, path or name it mentions.

## Working agreements

- Big tasks: plan first, get approval. Work stage by stage on a `stage/*` branch and commit locally.
- Pushing and merging (docs/adr/0014):
  - Push only the current stage branch (release tags: below), and only after all checks and reviewers pass: `git push -u origin <stage branch>`.
  - Then open its pull request with `gh pr create --base main --head stage/<name> --title <words> --body-file <file>`.
  - Wait for CI with `gh pr checks stage/<name> --watch`.
  - Before merging, check with `gh pr view stage/<name> --json baseRefName,headRefName,isCrossRepository` that the base is `main` and the pull request is not from a fork.
  - Merge with `gh pr merge stage/<name> --squash --delete-branch`, and only if all of these hold:
    - every CI job succeeded;
    - every reviewer ran to completion (one cut off by a limit counts as not run);
    - no critical or high finding is open.
  - After the merge: `git switch main`, `git pull`, delete the local branch (`git branch -d stage/<name>`), `git fetch --prune`.
  - Then wait for the CI run on `main` for the merge commit, and read its result with `gh run list` and `gh run view`. Report its link and result in the stage report. Start the next stage only if it is green. A cancelled run is neither green nor red: wait for the run of the latest commit on `main`, and report to the user if there is none. If it is red: stop all other work, diagnose by reading only, and report to the user. Never re-run it (`gh run rerun` stays refused).
  - A leftover remote stage branch may be deleted with `git push origin --delete stage/<name>`, one branch per command, only when `gh pr list --state all --head stage/<name> --json state,isCrossRepository` shows a merged pull request from this repository and none open (docs/adr/0030).
  - Each stage's pull request appends its summary (what changed, decisions, what is deferred) to `docs/stage-log.md`.
  - CI red on the pull request: read the failed logs and fix. After two failed attempts, stop and wait for the user.
  - Also stop and wait for a task only the user can do, or for a decision that cannot be undone.
  - Release tags (docs/adr/0014, workflow step 6): never on your own. When a stage or release needs a tag, check by reading that the commit is on `origin/main` with a green run and that `pnpm release:check-tag` accepts it. Then stop, give the user a short checklist of what to try by hand, and wait. Only after the user wrote in the chat to push that exact tag: `git tag -a v<major>.<minor>.<patch> <full commit hash> -m <text>`, check its commit with `git rev-list -n 1 <tag>`, then `git push origin v<major>.<minor>.<patch>`. One confirmation covers one tag name on one commit, never another. Without it, never push a tag, even if the hook would allow it. Never move, delete or reuse a tag. The release workflow creates the GitHub release.
  - Never push `main`. Never `--force` (or `-f`, `+refspec`). Never delete remote branches other than through the merge or the merged-stage-branch form above. Never change a pull request in any other way. Never make writing `gh api` calls. Use only `gh` commands that read (the allowlist in docs/adr/0014). Never point git or gh at another repository (`-R`, `GH_REPO`, remotes), and never `cd` in a command that pushes, opens or merges.
  - The PreToolUse hook (`git-push-guard.ts`) allows only these exact forms, and `.claude/settings.json` denies the main variants. Both are a safety net only.
  - The repository is on GitHub Free without branch protection (Stage 0 decision), so these local rules are the only guard for `main`. Never weaken them beyond docs/adr/0014.
- Run `pnpm verify` after every change. Never claim something works unless it was run or checked in current official docs; otherwise say "unverified".
- Never create, read or touch real secrets. Placeholders and fictional data only. `.env*` files are blocked by hooks.
- Ask before critical operations (deleting data, changing CI permissions, anything outward-facing).
- New architecture decision → new ADR in `docs/adr/` (copy `0000-template.md`).
- **Languages:** the app supports English, German and Turkish (docs/adr/0056). Every new text a user reads (web app, email, Keycloak page, error message) exists in all three in the same change; a test fails when a key is missing in any locale.
- No abstraction without a second implementation or a likely change; say which.

## Details

Topic rules live in `.claude/rules/` (TypeScript, testing, security, architecture). Read-only reviewers live in `.claude/agents/`; they never edit files.
