# Changelog

Foundation changes that products copied from this repository may want to port (docs/adr/0003).

## Unreleased

### Stage 4: authentication (and Redis)

- Redis 8.6 as a foundation component (ADR 0008): Compose service pinned by digest, 127.0.0.1 only, unprivileged, AOF. ACL users `admin` and `web`; `web` is limited to keys `<name>:web:*` and an allow-list of commands. `maxmemory` with `noeviction`; single node only. Port `portBase + 379`; passwords in `.env.example`. Covered by `infra:test`, `check:names` (key permissions per user) and `@workspace/testing` `startTestRedis()`.
- `@workspace/auth`: access token verifier (RS256 only, issuer, audience, expiry, `typ: Bearer`) and Express middleware `requireAuthentication` (401 for bad tokens, 503 when the issuer's keys are unavailable); integration tests against a real Keycloak (ADR 0009).
- `apps/web` (Next.js 16): backend-for-frontend with login (code flow, PKCE, confidential client `web`), server-side sessions in Redis encrypted with AES-256-GCM, cookie `__Host-<name>-session` (HttpOnly, Secure, SameSite=Lax), refresh under a Redis lock with fenced writes, logout and revocation that take effect at once. Pages get the user, never tokens (dependency rule `pages-get-no-tokens`). `pnpm web:dev|web:start|web:e2e`; Playwright test of login and logout, also in the CI `infra` job.
- Keycloak realm: client `web` (redirect URIs from `WEB_PORT`, audience `api`), refresh token rotation (`revokeRefreshToken`). An existing local Keycloak picks this up after `pnpm infra:reset --yes`.
- `@workspace/testing`: `startTestKeycloak()` (realm of `infra/`, code-flow `login` and `authorize` helpers) and `startTestRedis()`.
- `pnpm infra:down` and `infra:reset` work before `env:init` has added new keys.
- ADRs 0008 and 0009.

### Stage 3: service template

- `tooling/service-template` and `pnpm service:new <name> [--example]`. `examples/sample` is the template rendered for `sample`; `pnpm check:template` keeps them equal.
- Clean-architecture layers per service, enforced by dependency-cruiser (`pnpm check:deps`, `.dependency-cruiser.mjs`).
- `@workspace/http`: `buildOpenApiDocument` and `registerOperations` (OpenAPI 3.1 from Zod 4; handlers get input parsed with the published schemas; each service commits `openapi.json`, checked by a test), `startServer` (timeouts enforced within 1 s, graceful shutdown), `parseParams`.
- Service image: `turbo prune --docker`, production dependencies only, workspace symlinks kept, no development-only packages or package managers, non-root, digest-pinned base, root `.dockerignore` allowlist; smoke-tested in `pnpm test:integration`.
- `pnpm check:workflows` also checks that every Dockerfile's base images are pinned by digest.
- `@workspace/testing`: `startTestPostgres({ extraServices, network })`; provisioning script accepts `EXTRA_SERVICES` (reserved and repeated names refused).
- The template has no authentication, authorization or tenant isolation yet (later stages; docs/adr/0007).
- Copy drill also generates a service. CLAUDE.md: no GitHub branch protection (GitHub Free), so the local push guard is the only one.
- ADR 0007.

### Stage 2: backend core packages

- `@workspace/config` (Zod environment parsing, exit on invalid configuration), `@workspace/logger` (Pino with redaction of secrets and personal data), `@workspace/telemetry` (OpenTelemetry preload: traces, metrics, logs over OTLP; spans redacted like logs), `@workspace/http` (Express 5: request ids, strict bodies, problem+json, health), `@workspace/db` (pool, transactions, forward-only SQL migrations, one transaction each, that only run as the migrator role), `@workspace/testing` (Testcontainers PostgreSQL provisioned like `infra/`).
- `pnpm test:integration`; CI job `integration`.
- Dependency install scripts denied explicitly (`allowBuilds`).
- Turborepo `transit` task: lint, typecheck and test caches follow dependencies' source.
- Claude may push the current stage branch (never `main`, never forced, never merges): the PreToolUse hook allows only `git push [-u] origin stage/<name>` and refuses `gh pr merge`; deny rules in `.claude/settings.json` are a second net.
- ADR 0006.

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
