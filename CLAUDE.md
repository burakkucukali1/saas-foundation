# CLAUDE.md

Reusable SaaS foundation (Phase 1). Products are started by **copying** this repo (docs/adr/0003). No product-specific code here: no ERP vocabulary.

## Commands

- `pnpm install` — install (Node 26, pnpm 12; versions younger than 3 days are refused by policy)
- `pnpm verify` — format check, lint, typecheck, tests, name, workflow, template and dependency checks. Must pass before any task is done.
- `pnpm test:integration` — Testcontainers tests (Docker); run after changes to `packages/db`, `packages/auth`, `packages/testing`, `apps/web` or `infra/`
- `pnpm secrets:scan` / `pnpm secrets:selftest` — gitleaks via Docker
- `pnpm copy:drill` — proves the copy-and-rename workflow (with `project:remove-sample` and `service:new`) end to end
- `pnpm service:new <name> [--example]` — new service from `tooling/service-template` (docs/adr/0007). Change the template and `examples/sample` together: `pnpm check:template` keeps them equal. `pnpm check:deps` enforces the layer rules in `.dependency-cruiser.mjs`
- `pnpm env:init`, `pnpm infra:up|check|down|logs`, `pnpm infra:test` — local infrastructure (docs/adr/0005, Redis 0008). Never run `docker compose` directly; never read `.env` (scripts and tests do)
- `pnpm web:dev` / `pnpm web:e2e` — web app and its Playwright tests against the running infrastructure (docs/adr/0009); run `web:e2e` after changes to `apps/web`, `packages/auth` or the Keycloak realm

## Layout

`apps/` web (Next.js with its backend-for-frontend) · `services/` platform services · `packages/` shared `@workspace/*` libraries · `examples/` deletable samples (`sample` service) · `infra/` local Compose stack · `tooling/` tsconfig, eslint-config, service-template, repo scripts and Claude Code hooks · `docs/adr/` decisions · `project.config.json` names that change per product.

## Working agreements

- Big tasks: plan first, get approval. Work stage by stage on a `stage/*` branch and commit locally.
- Pushing: only the current stage branch, only after all checks and reviewers pass: `git push -u origin <stage branch>`. This exact form is allowed without a prompt in `.claude/settings.json`; the deny rules and the hook below still block everything else. Never push `main`, never `--force` (or `-f`, `+refspec`), never delete remote branches, never merge a PR. The user opens, reviews and merges the PR. The PreToolUse hook (Bash and PowerShell) allows only `git push [-u] origin stage/<name>`, and refuses merges, push/alias configuration and writing `gh api` calls; it is a safety net only. The repository is on GitHub Free without branch protection (Stage 0 decision), so these local rules are the only guard for `main`: never weaken them.
- Run `pnpm verify` after every change. Never claim something works unless it was run or checked in current official docs; otherwise say "unverified".
- Never create, read or touch real secrets. Placeholders and fictional data only. `.env*` files are blocked by hooks.
- Ask before critical operations (deleting data, changing CI permissions, anything outward-facing).
- New architecture decision → new ADR in `docs/adr/` (copy `0000-template.md`).
- No abstraction without a second implementation or a likely change; say which.

## Details

Topic rules live in `.claude/rules/` (TypeScript, testing, security, architecture). Read-only reviewers live in `.claude/agents/`; they never edit files.
