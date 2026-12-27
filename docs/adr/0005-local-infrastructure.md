# 0005. Local infrastructure with Docker Compose

- Status: Accepted
- Date: 2026-12-15
- Amended by: docs/adr/0008 (Redis), docs/adr/0011 (backfills under row-level security), docs/adr/0012 (broker users and the events exchange); docs/adr/0017 (Grafana dashboards and alert rules from files; per-queue RabbitMQ metrics); docs/adr/0018 (environments local and ci; secrets only in the generated .env); docs/adr/0026 (the login theme is mounted from `infra/keycloak/themes`; `infra:up` applies the realm file's theme and language settings to an existing realm); docs/adr/0028 (an optional second Compose file, `infra/compose.grafana-cloud.yaml`, that the scripts add only when the three `GRAFANA_CLOUD_*` keys are set: the collector then also exports to Grafana Cloud with a token the person sets in `.env`, not a generated one)

## Context

Services from Stage 2 onward need PostgreSQL, RabbitMQ, Keycloak, a mail catcher and the observability stack locally and in CI. Several product copies may run on one machine. Secrets must never be committed.

## Decision

- One Compose file, `infra/compose.yaml` (plus, only when its keys are set, `infra/compose.grafana-cloud.yaml`, ADR 0028), driven only through `pnpm infra:up|down|check|logs|reset|provision`. The scripts pass the Compose project name (`project.config.json` `name`) and host ports (`portBase` + fixed offsets in `tooling/scripts/src/infra/ports.ts`). Two copies with different port bases run side by side. The scripts refuse a `DOCKER_HOST` that is not a local socket (`unix://` or `npipe://`), so local secrets never go to a remote daemon.
- Every host port binds to **127.0.0.1**. Every image is pinned by **digest**, at a version at least three days old (same rule as npm). Containers run with `no-new-privileges`, `cap_drop: [ALL]` and a `pids_limit`; only PostgreSQL and RabbitMQ get back the few capabilities their entrypoints need to drop from root to their own user (CHOWN, DAC_OVERRIDE, FOWNER, SETUID, SETGID). Memory limits are deferred: sensible values depend on the machine, and the stack is local only. Each service receives only the variables it needs (no `env_file`).
- **PostgreSQL 18.7** (not 19.0: a mature major over a `.0`). One server locally, but one **database per service** (tenancy, access, entitlement, audit, notification) with two roles each: `<service>_migrator` owns the database and its `public` schema; `<service>_app` is the runtime role with DML only (no TEMPORARY, no TRUNCATE, no DDL), `NOBYPASSRLS`, never owner, so row-level security will apply. Every role connects only to its own database; `postgres` and `template1` are closed to PUBLIC. Keycloak has its own database and role.
  - Default privileges cover the `public` schema only. A service that needs another schema grants it in its own migration.
  - **Migrations always run as `<service>_migrator`**, never as the superuser, or default privileges would not apply to the new objects. The Stage 2 migration runner checks `current_user` and refuses otherwise (strengthened in docs/adr/0006: also `session_user`, superuser, RLS bypass, role memberships and database).
  - **Timeouts per role:** migrator `lock_timeout` 5s and `statement_timeout` 15min (a migration waits briefly for locks instead of queueing traffic behind it); app `statement_timeout` 30s and `idle_in_transaction_session_timeout` 60s. Services may lower them per transaction.
  - **Provisioning is idempotent:** `infra/postgres/init/10-service-databases.sh` runs on first start and can be re-run with `pnpm infra:provision` (for example after adding a service or rotating a password in `.env`). Passwords come in through psql `\getenv`, never on a command line, and failing statements are not echoed to the server log.
  - **Deferred to Stage 5 (own ADR):** with `FORCE ROW LEVEL SECURITY`, a backfill run by the migrator sees zero rows unless the policy allows it. Options: (a) backfill per tenant with `SET LOCAL` of the tenant setting, (b) a separate `BYPASSRLS` backfill role used only by migrations, (c) `NO FORCE` / `FORCE` around the backfill inside the migration transaction. The choice comes with a test that a backfill really updates rows.
- **Keycloak 26.8** in `start-dev` with its PostgreSQL database. The realm is code: `infra/keycloak/realms/<name>-realm.json` (Keycloak requires that file name), imported on start. Secrets in it are environment placeholders. The `local-dev-cli` client (password grant) and the fictional users `alice` and `bob` exist **only in the local realm**. `KC_HOSTNAME` makes the issuer stable: `http://localhost:<port>/realms/<name>`. `sslRequired` is `external`, which allows plain HTTP from localhost only. An audience mapper for service tokens comes with authentication (Stage 4).
- **Local only, never for deployments:** `start-dev`, the local realm file and its test client and users. A unit test fails if any YAML, JSON or Dockerfile outside `infra/` references `start-dev` or `keycloak/realms`. Deployed realms are built from scratch with hosting.
- **RabbitMQ 4.4** with the management UI; a local administrator only. Per-service least-privilege users arrive with messaging (Stage 6).
- **Observability:** services send OTLP to the OpenTelemetry Collector, which routes traces to Tempo, logs to Loki (native OTLP) and metrics to Prometheus (native OTLP receiver). Grafana has the three datasources provisioned. Usage reporting is off in Grafana, Loki and Tempo.
- **Secrets:** `.env.example` (tracked) holds placeholders; `pnpm env:init` creates the untracked `.env` with random values (mode 600 on POSIX systems) and only adds missing keys on re-runs. Scripts and tests read `.env`; values are never printed. Grafana gets its own random `secret_key`.
- **Accepted local risks:** passwords are visible in the container environment (`docker inspect`) to anyone who can use the local Docker daemon, who could read the volumes anyway. The OTLP endpoints, Loki and Mailpit have no authentication; they bind to 127.0.0.1 only.
- `project:init` also renames files whose name contains the project name (the realm file); `check:names` checks the realm name and file name.

## Consequences

- `pnpm infra:test` proves the setup against the running stack (roles, isolation between service databases, tokens, issuer, datasource health, 127.0.0.1-only ports); CI runs it in its own job.
- The local realm is not a template for other environments: realms for deployed environments come with hosting, without the test client and users.
- The image set is large (about 3 GB) and Keycloak takes up to a minute to start.
- Dependabot does not update the image digests yet; updates are manual until that is set up and verified.
