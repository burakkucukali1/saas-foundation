# saas-foundation

A reusable foundation for SaaS products: authentication, tenant handling, authorization, observability, CI and shared building blocks, so no product rebuilds them. Each product starts as a **copy** of this repository (see [ADR 0003](docs/adr/0003-distribute-foundation-by-copy.md)).

Status: Phase 1, Stage 0 (repository and working setup). Services and the web app arrive in later stages.

## Prerequisites

- Node.js 26 (see `.nvmrc`)
- pnpm 12 (`npm i -g pnpm`; Node 25+ no longer bundles Corepack)
- Docker (for the secret scan now; for local infrastructure from Stage 1)

## Quick start

```sh
pnpm install
pnpm verify
```

## Commands

| Command                 | What it does                                                                    |
| ----------------------- | ------------------------------------------------------------------------------- |
| `pnpm verify`           | Format check, lint, typecheck, tests, name check, workflow pinning check        |
| `pnpm format`           | Format everything with Prettier                                                 |
| `pnpm secrets:scan`     | Scan the git history for secrets with gitleaks (Docker)                         |
| `pnpm secrets:selftest` | Prove the scanner detects a planted fake secret                                 |
| `pnpm project:init`     | Rename this copy (`--name <kebab-name> [--scope @kebab-scope]`)                 |
| `pnpm check:names`      | Check package names against `project.config.json`                               |
| `pnpm copy:drill`       | Copy, rename, install and verify in a temporary folder; fails on leftover names |

## Repository layout

```
apps/        web app and BFF (from Stage 4)
services/    platform services: tenancy, access, ... (from Stage 3)
packages/    shared @workspace/* libraries (from Stage 2)
examples/    deletable sample app (from Stage 5)
tooling/     tsconfig, eslint-config, repository scripts and Claude Code hooks
docs/adr/    architecture decision records
project.config.json   names that change per product
```

## Start a new product from a copy

1. **Get a clean copy with fresh history** (never copy `node_modules`, `.turbo`, `.env` files or Docker volumes):

   ```sh
   git clone --depth 1 git@github.com:<owner>/saas-foundation.git my-product
   cd my-product
   git rev-parse HEAD > FOUNDATION_BASE
   rm -rf .git
   git init -b main
   ```

2. **Rename** (updates `project.config.json` and every occurrence of the old name and scope, except `docs/adr/` and `CHANGELOG.md`):

   ```sh
   pnpm project:init --name my-product
   pnpm install
   ```

   Today this renames the product name and the workspace scope. Later stages extend the same command to the other per-product names, and this list grows with them: port base (Stage 1), database names and roles (Stage 1), Keycloak realm, client ids and redirect URIs (Stage 4), cookie prefix (Stage 4), OpenTelemetry namespace and Grafana folder (Stage 10).

3. **Remove the sample app** if you do not want it: `pnpm project:remove-sample` (available from Stage 5).
4. **Create fresh local configuration:** copy each `.env.example` to `.env` and generate new local values. Never reuse another project's `.env`.
5. **ADRs:** keep the foundation ADRs; number the product's ADRs after them.
6. **Check everything:** `pnpm verify`, then the first commit, then push to a new **private** repository.
7. **Repository settings** on the new GitHub repository: private visibility, Dependabot alerts on, Actions default workflow permissions read-only.

**Porting a later foundation fix:** in the foundation, `git diff <FOUNDATION_BASE>..<newer-commit>`, apply the relevant part in the product, update `FOUNDATION_BASE`. `CHANGELOG.md` lists what changed.

CI proves this workflow on every change with `pnpm copy:drill`.

## Working with Claude Code

`CLAUDE.md` holds the short working agreements; `.claude/rules/` the topic rules; `.claude/agents/` read-only reviewers (architecture, database, security, test). Hooks in `.claude/settings.json` block secret files, format and lint after edits, and run `pnpm verify` before Claude finishes. Hooks are a safety net, not a security boundary.
