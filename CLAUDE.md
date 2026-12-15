# CLAUDE.md

Reusable SaaS foundation (Phase 1). Products are started by **copying** this repo (docs/adr/0003). No product-specific code here: no ERP vocabulary.

## Commands

- `pnpm install` — install (Node 26, pnpm 12; versions younger than 3 days are refused by policy)
- `pnpm verify` — format check, lint, typecheck, tests, name and workflow checks. Must pass before any task is done.
- `pnpm secrets:scan` / `pnpm secrets:selftest` — gitleaks via Docker
- `pnpm copy:drill` — proves the copy-and-rename workflow end to end
- `pnpm env:init`, `pnpm infra:up|check|down|logs`, `pnpm infra:test` — local infrastructure (docs/adr/0005). Never run `docker compose` directly; never read `.env` (scripts and tests do)

## Layout

`apps/` web · `services/` platform services · `packages/` shared `@workspace/*` libraries · `examples/` deletable sample app · `infra/` local Compose stack · `tooling/` tsconfig, eslint-config, repo scripts and Claude Code hooks · `docs/adr/` decisions · `project.config.json` names that change per product.

## Working agreements

- Big tasks: plan first, get approval. Work stage by stage on a `stage/*` branch; commit locally, never push. The user reviews and pushes.
- Run `pnpm verify` after every change. Never claim something works unless it was run or checked in current official docs; otherwise say "unverified".
- Never create, read or touch real secrets. Placeholders and fictional data only. `.env*` files are blocked by hooks.
- Ask before critical operations (deleting data, changing CI permissions, anything outward-facing).
- New architecture decision → new ADR in `docs/adr/` (copy `0000-template.md`).
- No abstraction without a second implementation or a likely change; say which.

## Details

Topic rules live in `.claude/rules/` (TypeScript, testing, security, architecture). Read-only reviewers live in `.claude/agents/`; they never edit files.
