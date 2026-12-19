# Changelog

Foundation changes that products copied from this repository may want to port (docs/adr/0003).

## Unreleased

### Stage 14: notifications

- `services/notification` (new, ADR 0021), made from the service template:
  - consumes `entitlement.plan.changed.v1` and `entitlement.limit.reached.v1` (notifications of the tenant), and `tenancy.member.added.v1` and `tenancy.member.removed.v1` (membership by version: a removal ends the member's subscription and refuses a new one until a later `member.added`);
  - kinds and email templates (en, de) are code;
  - email subscriptions at the verified address of the caller's token; `GET /tenants/{id}/notifications`, `GET|PUT|DELETE /tenants/{id}/email-subscription`;
  - delivery state per email (`pending`, `sent`, `failed`), retries with backoff, at most 5 attempts, sent over SMTP (nodemailer; Mailpit locally) with TLS required unless `SMTP_REQUIRE_TLS=false`; `EMAIL_FROM` is required;
  - control-plane data: one database, no placement consumer, no outbox relay.
- `@workspace/auth`: `Principal.email`, only when the token marks it verified.
- `@workspace/contracts`: permission `notification.notifications.read`.
- `@workspace/web-core`: the API client sends PUT.
- `@workspace/testing`: `startTestMailpit`, `readMailpit` and `listMailpit`.
- `apps/web`: a Notifications panel on the tenant page with a switch for the emails; new required configuration `NOTIFICATION_URL`.
- `tooling/scripts`: `web:dev|web:e2e` also start the notification service (port `portBase+405`, emails to Mailpit); `web:e2e` gives the tests the tenants' ids and Mailpit's API; `e2e-operator.ts` changes a plan for them with its own database credentials.

### Stage 13: audit records

- `services/audit` (new, ADR 0020), made from the service template:
  - consumes every foundation event, version 1 (consumer `events`), each checked against its contract; a mismatch goes to the dead-letter queue;
  - `audit_records`, append-only: the migration revokes `UPDATE`, `DELETE` and `TRUNCATE` from the app role, and triggers refuse them for every role;
  - `GET /tenants/{id}/audit-records?limit=&cursor=` (newest first, opaque cursor);
  - control-plane data: one database, no placement consumer, no outbox relay.
- `@workspace/contracts`: permission `audit.records.read` (the generated `audit.notes.*` are gone).
- `apps/web`: an Activity panel on the tenant page; new required configuration `AUDIT_URL`; next-intl's time zone is `UTC`.
- `tooling/scripts`: `web:dev|web:e2e` also start the audit service (port `portBase+404`).

### Stage 12: entitlement and metering

- `services/entitlement` (new, ADR 0019), made from the service template:
  - the plan catalog in code (`src/domain/catalog.ts`): example plans `free` (default), `standard`, `enterprise`, features, and meters `members` (gauge) and `api-calls` (monthly);
  - `GET /tenants/{id}/entitlements`, `GET /tenants/{id}/features/{feature}`, `POST /tenants/{id}/usage/{meter}` (all or nothing, 409 past the limit);
  - the operator CLI `node src/cli.ts plan assign --tenant <id> --plan <key>`; no HTTP operation changes a plan;
  - the members gauge from `tenancy.member.added.v1` and `tenancy.member.removed.v1` (consumer `tenancy-members`, versions applied forwards only);
  - events `entitlement.plan.changed.v1` and `entitlement.limit.reached.v1`;
  - control-plane data: one database for every tenant, no placement consumer and no silo databases.
- `@workspace/contracts`: `entitlement-v1.ts` (`ENTITLEMENT_EVENTS`, `ENTITLEMENT_KEY`, payload schemas); permissions `entitlement.entitlements.read` and `entitlement.usage.record`.
- `apps/web`: a plan panel on the tenant page; new required configuration `ENTITLEMENT_URL`.
- `tooling/scripts`: `web:dev|web:e2e` also start the entitlement service (port `portBase+403`).

### Stage 11: CI/CD, releases and secret sources

- Changesets (`pnpm changeset`) versions every workspace package at one version (`fixed`), with package changelogs; nothing is published to a registry. The first version, 0.1.0, is pending in `.changeset/` (ADR 0018; amends ADR 0003).
- `tooling/scripts`:
  - `images:scan` builds every `services/*` image, writes a CycloneDX SBOM and a Trivy report per image to `.tmp/images`, and fails on a CRITICAL vulnerability with a fix; HIGH and unfixed CRITICAL are reported;
  - `images:selftest` proves the gate fails on a fixture SBOM;
  - `images:push` and `release:check-tag` for the release workflow;
  - Trivy 0.77.0 runs from a digest-pinned, signature-checked GHCR image;
  - `check:secret-sources` (in `verify`): secret keys in `.env.example` are generated, Compose takes secrets from `.env` only, workflows use no secret but `GITHUB_TOKEN`, no secret files are tracked;
  - `check:workflows` refuses write permissions at the top level, `write-all`, writes other than `contents` and `packages`, writes outside workflows started by tag pushes only, and YAML merge keys;
  - the service template's `package.json` takes the workspace version (`__version__`); `check:template` ignores the changelog Changesets writes;
  - `copy:drill` bumps the version in the renamed copy and checks the release tag.
- CI: job "Container images" (selftest, scan, SBOMs kept for 7 days).
- `.github/workflows/release.yml`: on a `v*.*.*` tag on `main`, checks the tag against the versions, scans, pushes `ghcr.io/<owner>/<project>-<service>:<version>` (`packages: write` in that job only), then creates the GitHub release with the SBOMs and reports (`contents: write` in that job only).

### Stage 10: observability end to end

- `@workspace/telemetry` (ADR 0017):
  - `./web` (`startWebTelemetry`, `shutdownWebTelemetry`) for Next.js; it ignores the browser's `traceparent` unless `WEB_TRUST_INCOMING_TRACE=true`;
  - the trace pipeline moved to `pipeline.ts`;
  - W3C trace context only (no baggage), and every trace recorded whatever the caller's sampled flag (`tracePropagator`, `traceSampler`, `edgePropagator`);
  - span names keep no URL or query string;
  - resource detectors limited to service, instance and environment (no host, process owner or command line).
- `@workspace/http`: `bindRequestTenant`; `registerOperations` binds a `tenantId` path parameter, so request logs carry `tenantId` and spans `tenant.id`. `TENANT_PARAM` moved here from `@workspace/authz` (re-exported there). `RequestContext` has no tenant field.
- `@workspace/authz`: `processAccessEvent`; the decision-cache listener traces each access event as a consumer span, with `tenant.id`.
- tenancy service: `GET /tenants/{slug}` binds the resolved tenant to its request log.
- `@workspace/messaging`: exports `traceHeaders` and `restoreTraceContext`.
- `@workspace/web-core`: the API client sends `DELETE`.
- `apps/web`: OpenTelemetry (`src/instrumentation.ts`); role deletion (`DELETE /api/tenants/{slug}/roles/{id}`, Origin-checked) with a button in the roles panel.
- `infra/`:
  - Grafana dashboard "Services overview" and alert rules "Dead letters waiting" and "Server errors above 5 %", provisioned from files;
  - Prometheus scrapes RabbitMQ's per-queue depth, without the decision-cache queues;
  - the sample's database and broker user (marked blocks in `.env.example` and `infra/compose.yaml`).
- `tooling/scripts`:
  - `web:dev|web:e2e` start the services with telemetry (metrics every 15 s) and also start the sample (port `portBase+402`); the migrator's connection string goes to the migration step only;
  - `web:e2e` passes Grafana's local login to the tests, not to the web app;
  - `infra:logs --full [service ...]` prints every line of the named containers;
  - `infra:test` checks that a log record sent to the collector reaches Loki;
  - `project:remove-sample` deletes the sample blocks (`#` and `//` comments), also in `ports.ts`, `local-services.ts` and the observability test; `copy:drill` checks that none is left.
- CI: the "Local infrastructure" job frees disk space before `infra:up` (Loki refuses writes above 90 % disk usage) and prints disk usage and full Loki, Tempo and collector logs on failure.
- After pulling: `pnpm env:init`, `pnpm infra:up`, `pnpm infra:provision`.

### Stage 9: frontend foundation

- `packages/design-tokens` (new, ADR 0016): `tokens.json`, the single theme file, parsed with Zod; `themeCss()` writes Tailwind v4's `@theme` block, which removes Tailwind's defaults.
- `packages/ui` (new): shadcn/ui-style components on token classes only; browser tests for the theme swap and axe (`pnpm ui:test`, CI job `ui`).
- `packages/web-core` (new): Zod-parsed API client, TanStack Query client, locale helpers for next-intl, tenant switcher, query provider, error fallback.
- `tooling/eslint-config`: the rule `theme/no-literal-styles` and `themeConfig()`.
- `apps/web`:
  - Tailwind with the generated theme, next-intl (`en`, `de`, from Accept-Language), TanStack Query;
  - tenant pages `/t/{slug}` (membership checked by the tenancy service; others are 404) with the tenant switcher and the tenant's roles;
  - JSON routes `/api/tenants/{slug}/roles` that require our Origin and a JSON body of at most 16 KiB;
  - a nonce-based Content-Security-Policy and security headers;
  - new required configuration `TENANCY_URL` and `ACCESS_URL`;
  - `src/server/tenant-data.ts` is the second module pages may import.
- `tooling/scripts`: `web:dev|start|e2e` start the tenancy and access services locally (ports `portBase+400/401`); `web:e2e` provisions fictional tenants through the provisioning CLI.
- `pnpm-workspace.yaml`: the install scripts of `@swc/core` and `@parcel/watcher` (next-intl's extractor) are denied.

### Stage 8: tenant provisioning

- `services/tenancy` (ADR 0015):
  - `src/cli.ts`, the provisioning CLI, which runs the saga `register` → `databases` (silo only) → `owner` → `activate`. A failure is undone in reverse and the tenant marked `failed`. Running again returns, resumes or retries; another request for the slug is a conflict; an advisory lock refuses a concurrent run. Exit codes 0, 1, 2; the result is one JSON line on stdout;
  - migrations: the messaging tables, `tenants.status`, `provisioning_sagas`, and a read-only lookup by slug behind `app.provisioning`;
  - events `tenancy.member.added.v1`, `tenancy.member.removed.v1` and `tenancy.tenant.provisioned.v1` through its outbox, relayed by the CLI;
  - `GET /me/tenants` and `GET /tenants/{tenantSlug}` show only active tenants.
- `services/access`: consumes `tenancy.member.added.v1` (gives the named system role, once) and `tenancy.member.removed.v1` (removes all of the subject's assignments), and answers each `member.added` it applies with `access.membership.applied.v1`. Membership events carry a `version`; access keeps the last one per tenant and subject (`membership_versions`) and ignores older events, so out-of-order delivery cannot undo a later change. The service now starts a consumer, so it needs the broker's `access` user to declare its queues.
- `@workspace/contracts`: `tenancy-v1.ts` (event types, payloads, `PLACEMENTS`) and `access.membership.applied.v1`.
- `@workspace/db`: silo databases (`createSiloDatabase`, `dropSiloDatabase`, `listSiloDatabases`, `siloDatabaseName`, `withDatabase`). The migrator's guard accepts a silo database of its own service.
- `@workspace/tenancy` (new): the placement read model and its consumer, the tenant-aware connection factory `tenantPools` (pool or silo, with a row-level security check per silo database) and `migrateServiceAndSilos`.
- Service template and `examples/sample`: the `tenant_placements` migration, a placement consumer, repositories on `tenantPools`, an outbox relay per silo database (every silo opened at start-up), 503 for a tenant the service has not heard of, and a migration step that migrates the silo databases too. The notes list now maps errors to problems like the other operations. `tenancy` is a reserved service name.
- `pnpm cli`: runs the provisioning CLI against the local infrastructure, after the tenancy migrations. It passes the tenant-data services the local infrastructure provisions as silo services.

### Stage 7: access

- `services/access` (ADR 0013):
  - roles per tenant and assignments with a scope (the tenant, or one resource), under row-level security. A composite foreign key keeps an assignment from naming another tenant's role;
  - the decision API `POST /v1/tenants/{tenantId}/decisions`, which answers for the caller's own token. Deny by default;
  - no escalation: giving or taking away a role, and creating or deleting one, needs every permission of that role. The tenant's last owner cannot be removed;
  - roles that name a permission the catalog dropped are listed as flagged (`unknownPermissions`);
  - events `access.assignments.changed.v1` and `access.role.changed.v1` through its outbox.
- `@workspace/contracts`: the permission catalog (`PERMISSIONS`, with a block per generated service), the system role `owner`, and the access service's v1 contract (decision request and response, event types and payloads).
- `@workspace/authz`:
  - `authorizeOperations` for `registerOperations`. Every operation must declare a catalog permission and live under `/tenants/:tenantId`, or the service refuses to start. Requests are checked after parsing and before the handler: 403 when denied, 503 when the access service gives no answer;
  - `createAccessClient`, a decision cache with a 30-second time to live, and `accessUrl`, the schema of `ACCESS_URL`;
  - `startDecisionCacheInvalidation`, which forgets cached decisions on the access service's events (one exclusive queue per instance; only events published by the `access` broker user).
- `@workspace/http`: operations may declare `permission` and `resource`; `registerOperations` takes an `authorize` option and refuses declared permissions without it. OpenAPI shows `x-permission`, bearer security and 401, 403 and 503. `authenticated: true` documents a token-only operation.
- `@workspace/auth`: `issuerUrl`, the configuration schema of `OIDC_ISSUER`, moved from the tenancy service.
- Service template and `examples/sample`: authentication and a permission on every operation (`<service>.notes.read`, `<service>.notes.write`; reading one note may be allowed for that note alone). New variables `OIDC_ISSUER`, `TOKEN_AUDIENCE` and `ACCESS_URL`. The "do not expose a generated service" warning is gone. The image test checks 401 and publishes through the outbox directly.
- `pnpm service:new` adds the new service's permission block to the catalog; `pnpm project:remove-sample` removes the sample's. `authz` and `contracts` are now reserved service names.
- Workflow (ADR 0014): Claude may open a stage branch's pull request into `main` and squash-merge it once every CI job passed, every reviewer ran to completion and no critical or high finding is open. The PreToolUse hook and `.claude/settings.json` allow only the exact `gh pr create`, `gh pr checks` and `gh pr merge` forms. `docs/stage-log.md` records each stage.

### Stage 6: messaging

- `@workspace/messaging` (ADR 0012) has:
  - an event envelope, validated with Zod. Types are named `<service>.<entity>.<fact>.v<N>`, and each event has one tenant and a correlation id;
  - `enqueueEvent`, which writes an event into a transactional outbox;
  - `startOutboxRelay`, which publishes in `SKIP LOCKED` batches with publisher confirms and backs off while the broker is down. It parks rows it can never publish, so they cannot block the outbox;
  - `startConsumer`, with an inbox per consumer: an event's database effects commit once, in its tenant's transaction. Retries go through a delay queue, counted by an `x-attempt` header, and end in a dead-letter queue. Consumers accept an event only from the service its type names, as validated by the broker (`user_id`), and refuse an event that another service's queue dead-lettered back into `events`.

  Trace context travels with the event, so one trace runs from the request through the publish to every consumer. Consumer logs carry `tenantId` and `correlationId`.

- RabbitMQ: the `events` topic exchange and one user per service, provisioned by `infra/rabbitmq/provision.sh` after every `pnpm infra:up` and with `pnpm infra:provision`.
  - A service user may publish only its own event types (topic permissions) and use only its own queues. The default exchange is not granted.
  - The script refuses a service named like the broker's administrator or guest. `pnpm verify` checks that both provisioning scripts and compose list the same services.
  - New keys `RABBITMQ_<SERVICE>_PASSWORD` in `.env`: run `pnpm env:init`, then `pnpm infra:up`.
- Service template and `examples/sample` get:
  - the messaging migration (outbox and inbox under row-level security);
  - `RABBITMQ_URL` and the relay in `main.ts`;
  - `<service>.note.created.v1`, written with the note in one transaction. The request id becomes the correlation id.

  A generated service needs its own broker user: `service:new` prints the steps, and tests provision it with `EXTRA_SERVICES`. `auth`, `messaging`, `guest` and `admin` are now reserved service names.

- `@workspace/db`: `withTransaction` throws `TransactionRolledBackError` when `COMMIT` rolled back because the work swallowed a failed statement.
- CI: the integration tests run in two jobs, Keycloak suites (`packages/auth`, `apps/web`) and services (all other packages), so that Keycloak starts within its time limit on a 2-vCPU runner. The Keycloak suites' start-up hook gets 300 s, and the messaging test files run one after another.
- `@workspace/testing`: `startTestRabbitMq({ extraServices, network })`, provisioned by the same script as the local stack.
- ADR 0012.

### Stage 5: tenancy and row-level security

- `@workspace/db`: `withTenantTransaction` (first statement `set_config('app.tenant_id', $1, true)`), `withSettingsTransaction` for other `app.*` settings, `rowSecurityProblems`, the startup check `rowSecurityHoldsAtStartup` and the readiness check `rowSecurityReadiness`. A service refuses to start, and is not ready while it runs, when its runtime role is (or is a member of) a superuser or `BYPASSRLS` role, owns a relation, may `TRUNCATE` a table, can read a materialized view, or when any table lacks `ENABLE` and `FORCE` row-level security (ADR 0010).
- Service template and `examples/sample`: `notes` carries `tenant_id` leading its primary key and index, row-level security `ENABLE` and `FORCE` with a `NULLIF(current_setting('app.tenant_id', true), '')::uuid` policy, a repository that runs every query in a tenant-scoped transaction, and routes under `/tenants/{tenantId}/notes`. The creating migration changed in place: reset a local database that ran the old one (`pnpm infra:reset --yes`). Still no authentication or membership check in the template (Stage 7); do not expose a generated service.
- `services/tenancy`: tenant registry (slug, name, pool or silo placement) and many-to-many memberships under row-level security; `GET /me/tenants` and `GET /tenants/{tenantSlug}` behind `requireAuthentication`; 403 for a non-member and for an unknown slug alike.
- Data backfills under `FORCE`: `NO FORCE` / `FORCE` around the backfill inside its migration (ADR 0011). `assertSqlMigrations` refuses a `NO FORCE` without a later `FORCE` (and `DISABLE` without `ENABLE`) on the same table; tests show that a naive backfill updates nothing and the prescribed one updates every tenant.
- `pnpm project:remove-sample`; the copy drill removes the samples before it verifies. After `project:init`, run `pnpm format` (new names change line widths); the README and the copy drill do.
- `@workspace/testing`: `startTestPostgres({ extraServices })` skips services infra/ provisions already, so generated platform services can name themselves; repeated names get their own error.
- ADRs 0010 and 0011.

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
