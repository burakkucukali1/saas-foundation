# CLAUDE.md

Reusable SaaS foundation (Phase 1). Products are started by **copying** this repo (docs/adr/0003). No product-specific code here: no ERP vocabulary.

## Commands

- `pnpm install` — install (Node 26, pnpm 12; versions younger than 3 days are refused by policy)
- `pnpm verify` — format check, lint, typecheck, tests, name, workflow, template, dependency and secret-source checks. Must pass before any task is done.
- `pnpm test:integration` — Testcontainers tests (Docker); run after changes to `packages/db`, `packages/auth`, `packages/testing`, `apps/web` or `infra/`
- `pnpm secrets:scan` / `pnpm secrets:selftest` — gitleaks via Docker
- `pnpm images:scan` / `pnpm images:selftest` — build the service images, SBOMs, Trivy gate (fails on a CRITICAL with a fix); run after changes to Dockerfiles, `services/` dependencies or `tooling/scripts/src/ci`. Versions: `pnpm changeset`; releases come from tags a person pushes (docs/adr/0018). `pnpm check:secret-sources` (in verify): secrets only in the generated `.env` and `GITHUB_TOKEN`
- `pnpm copy:drill` — proves the copy-and-rename workflow (with `project:remove-sample` and `service:new`) end to end
- `pnpm service:new <name> [--example]` — new service from `tooling/service-template` (docs/adr/0007). Change the template and `examples/sample` together: `pnpm check:template` keeps them equal. `pnpm check:deps` enforces the layer rules in `.dependency-cruiser.mjs`
- `pnpm env:init`, `pnpm infra:up|check|down|logs`, `pnpm infra:test` — local infrastructure (docs/adr/0005, Redis 0008). Never run `docker compose` directly; never read `.env` (scripts and tests do)
- `pnpm web:dev` / `pnpm web:e2e` — web app and its Playwright tests against the running infrastructure, with the tenancy, access, entitlement, audit, notification and sample services started as local processes, traced into Tempo and Loki (docs/adr/0009, 0016, 0017); run `web:e2e` after changes to `apps/web`, `packages/auth`, `packages/web-core`, `packages/telemetry`, `packages/http`, `packages/authz`, the services, the Keycloak realm or `infra/`. Dashboards and alert rules: `infra/grafana/provisioning`
- `pnpm ui:test` — component browser tests (theme swap with a fixture theme, axe); run after changes to `packages/ui` or `packages/design-tokens`. The theme is `packages/design-tokens/tokens.json` only; `theme/no-literal-styles` bans literal styles in components

## Layout

`apps/` web (Next.js with its backend-for-frontend) · `services/` platform services · `packages/` shared `@workspace/*` libraries · `examples/` deletable samples (`sample` service) · `infra/` local Compose stack · `tooling/` tsconfig, eslint-config, service-template, repo scripts and Claude Code hooks · `docs/adr/` decisions · `project.config.json` names that change per product.

## Working agreements

- Big tasks: plan first, get approval. Work stage by stage on a `stage/*` branch and commit locally.
- Pushing and merging (docs/adr/0014):
  - Push only the current stage branch, and only after all checks and reviewers pass: `git push -u origin <stage branch>`.
  - Then open its pull request with `gh pr create --base main --head stage/<name> --title <words> --body-file <file>`.
  - Wait for CI with `gh pr checks stage/<name> --watch`.
  - Before merging, check with `gh pr view stage/<name> --json baseRefName,headRefName,isCrossRepository` that the base is `main` and the pull request is not from a fork.
  - Merge with `gh pr merge stage/<name> --squash --delete-branch`, and only if all of these hold:
    - every CI job succeeded;
    - every reviewer ran to completion (one cut off by a limit counts as not run);
    - no critical or high finding is open.
  - After the merge: `git switch main`, `git pull`, delete the local branch, start the next stage.
  - Each stage's pull request appends its summary (what changed, decisions, what is deferred) to `docs/stage-log.md`.
  - CI red: read the failed logs and fix. After two failed attempts, stop and wait for the user.
  - Also stop and wait for a task only the user can do, or for a decision that cannot be undone.
  - Never push `main`. Never `--force` (or `-f`, `+refspec`). Never delete remote branches other than through the merge. Never change a pull request in any other way. Never make writing `gh api` calls. Use only `gh` commands that read (the allowlist in docs/adr/0014). Never point git or gh at another repository (`-R`, `GH_REPO`, remotes), and never `cd` in a command that pushes, opens or merges.
  - The PreToolUse hook (`git-push-guard.ts`) allows only these exact forms, and `.claude/settings.json` denies the main variants. Both are a safety net only.
  - The repository is on GitHub Free without branch protection (Stage 0 decision), so these local rules are the only guard for `main`. Never weaken them beyond docs/adr/0014.
- Run `pnpm verify` after every change. Never claim something works unless it was run or checked in current official docs; otherwise say "unverified".
- Never create, read or touch real secrets. Placeholders and fictional data only. `.env*` files are blocked by hooks.
- Ask before critical operations (deleting data, changing CI permissions, anything outward-facing).
- New architecture decision → new ADR in `docs/adr/` (copy `0000-template.md`).
- No abstraction without a second implementation or a likely change; say which.

## Details

Topic rules live in `.claude/rules/` (TypeScript, testing, security, architecture). Read-only reviewers live in `.claude/agents/`; they never edit files.
