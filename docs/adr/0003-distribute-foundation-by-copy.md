# 0003. Distribute the foundation by copy, not by packages

- Status: Accepted
- Date: 2026-12-15
- Amended by: docs/adr/0018 (the foundation's own versions and service images, released from tags; still no package registry)
- Amended by: docs/adr/0032 (`project:init` also renames the display name and the other spellings of the name; telemetry carries the name as `service.namespace`)

## Context

Several separate SaaS products will be built on this foundation. Options were: publish versioned npm packages and container images that products consume; keep all products in one monorepo; or copy the foundation into a new project per product. The owner chose copying.

## Decision

- Each product starts as a **copy** of this repository with fresh git history. Nothing is published to a package registry; internal packages stay private workspace packages.
- Each product deployment runs its **own instance** of the platform services, built from its copy.
- Names that differ per product live in `project.config.json` and are applied by `pnpm project:init`; `pnpm check:names` verifies consistency.
- The sample app lives in `examples/` and is removable; foundation core never depends on it.
- A copy records its source commit in `FOUNDATION_BASE`. The foundation keeps a `CHANGELOG.md`.
- CI runs `pnpm copy:drill` (copy, rename, install, verify, no leftover names) on every change.

## Consequences

- Products evolve independently; there is no package registry. The foundation and each copy version their packages and release their service images from tags (docs/adr/0018).
- Foundation fixes do **not** reach existing products automatically. To port one: in the foundation, `git diff <FOUNDATION_BASE>..<newer commit>`; apply the patch in the product; update `FOUNDATION_BASE`. The CHANGELOG says which changes matter.
- Every new per-product name (ports, Keycloak realm, database names, cookie prefix) must be added to `project.config.json`, `project:init` and `check:names` in the stage that introduces it.
