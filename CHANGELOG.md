# Changelog

Foundation changes that products copied from this repository may want to port (docs/adr/0003).

## Unreleased

### Stage 1: local infrastructure

- Docker Compose stack (`infra/`): PostgreSQL 18 (database per service, migrator and app roles), RabbitMQ 4.4, Keycloak 26.8 (realm as code, local test client and fictional users), Mailpit, OpenTelemetry Collector, Prometheus, Loki, Tempo, Grafana. Images pinned by digest; ports on 127.0.0.1 only.
- `project.config.json` gains `portBase`; `project:init --port-base`; renames files containing the project name; `check:names` checks the realm.
- `pnpm env:init` (generated local secrets), `pnpm infra:*`, `pnpm infra:test` (integration tests); CI job `infra`.
- ADR 0005.

### Stage 0: repository and working setup

- pnpm workspaces, Turborepo, TypeScript 6.0 strict, ESLint, Prettier, Vitest.
- `project.config.json`, `pnpm project:init`, `pnpm check:names`, `pnpm copy:drill`.
- Claude Code: CLAUDE.md, rules, hooks (protect secret files, format and lint on edit, verify on stop), read-only reviewer agents.
- CI: verify, dependency audit, gitleaks secret scan with self-test, copy drill; workflow pinning check.
- ADRs 0001–0004.
