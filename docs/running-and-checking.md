# Running and checking

How to look inside the running stack: what each piece of infrastructure is for, how to open it, and how to tell it is healthy. Then: following one request end to end, the dashboard and alerts, and every `pnpm` command.

Start the stack first ([Getting started](getting-started.md)). Logins are described there under "Local users"; every password is in your `.env`, never in this handbook.

## The whole picture

```mermaid
flowchart LR
  Browser -->|cookie only| Web[Web app + BFF<br/>:15000]
  Web -->|OIDC| KC[Keycloak :15080]
  Web -->|sessions| Redis[(Redis :15379)]
  Web -->|Bearer token| Svc[Services<br/>:15400-15405]
  Svc -->|JWKS| KC
  Svc --> PG[(PostgreSQL :15432)]
  Svc <-->|events| MQ[RabbitMQ :15672]
  Svc -->|SMTP| MP[Mailpit :15025]
  Web -. OTLP .-> OC[OTel Collector<br/>:15317 / :15318]
  Svc -. OTLP .-> OC
  OC --> Tempo
  OC --> Loki
  OC --> Prom[Prometheus]
  Prom -->|scrape| MQ
  Prom -->|scrape| KC
  Graf[Grafana :15300] --> Tempo
  Graf --> Loki
  Graf --> Prom
```

`pnpm infra:check` is the quickest health check for all containers at once:

```text
  ok  grafana          running healthy
  ok  keycloak         running healthy
  ok  loki             running
  ...
infra:check OK
```

Loki, Tempo and the collector have no container health check (the collector image has no shell), so they show only `running`. `pnpm infra:test` covers them: it sends a log record through the collector and reads it back from Loki.

## Infrastructure, one by one

### Keycloak — identity

- **For:** signing users in. It is the identity provider only; tenants and permissions live in the platform services ([ADR 0009](adr/0009-authentication.md)).
- **In this project:** realm `saas-foundation`, imported from `infra/keycloak/realms/saas-foundation-realm.json` on first start; `pnpm infra:up` re-applies its login theme `app` and languages to an existing realm. Clients: `web` (confidential, used by the BFF) `local-dev-cli` (public, local only, used by tests to get tokens) `tenancy-service` (confidential, client credentials only: tenancy's own identity, docs/adr/0034) `operator-service` (the same, for the operator actions of `pnpm cli`, docs/adr/0038) `notification-service` (the same, for asking Keycloak to send password emails, docs/adr/0050, and reading changes of two-factor authentication, docs/adr/0053) `notifier-service` (the same service asking access who may still read notifications, docs/adr/0069) and `directory-service` (the same, for reading members' names, docs/adr/0052). `pnpm infra:up` also creates or updates the service clients in an existing realm, with their secrets from `.env`, and applies the user profile (only administrators change an email address) and the client roles of the realm file's users. It also applies what two-factor authentication needs: signing in with a recovery code, ten failed attempts before an account waits, and the record of credential changes, kept for 7 days (docs/adr/0053). Self-registration is off. Users `alice` and `bob`; `pnpm web:e2e` adds a user `e2e-signup-<time>` on each run, with a verified address and no tenant (ADR 0039).
- **URL:** <http://localhost:15080>. Admin console: <http://localhost:15080/admin/>, user `admin`.
- **Look at:** Users, Clients, Sessions of realm `saas-foundation`. Failed logins appear in `pnpm infra:logs keycloak` as `LOGIN_ERROR` lines.
- **Two-factor authentication locally:** set it up on the security page with any authenticator app. If you lose it, delete the user's OTP and recovery codes in the admin console (Users → the user → Credentials); this sends no email. The emails about the user's own changes arrive in Mailpit within seconds.
- **Healthy:** `infra:check` says `healthy` (the container checks port 9000 inside, which is not published). From the host: <http://localhost:15080/realms/saas-foundation/.well-known/openid-configuration> answers 200.
- The realm import only happens into an empty database: realm changes other than the look, the service clients, the user profile, the users' client roles and the settings for two-factor authentication (which `pnpm infra:up` applies) need `pnpm infra:reset --yes`.

### PostgreSQL — data

- **For:** every service's data, and Keycloak's.
- **In this project:** one database per service (`tenancy`, `access`, `entitlement`, `audit`, `notification`, `sample`), each with two roles: `<service>_migrator` owns the tables and runs migrations; `<service>_app` is the runtime role, bound by row-level security. They are created by `infra/postgres/init/10-service-databases.sh` and re-applied by `pnpm infra:provision`. A silo tenant gets extra databases named `<service>_<tenant id as 32 hex digits>`, for the tenant-data services made from the template only (locally: `sample`).
- **Address:** `127.0.0.1:15432`, superuser `postgres`. Use any PostgreSQL client you have; none is part of the project (unverified which clients work best on your machine).
- **Look at:** the `outbox` and `inbox` tables of a service, `migrations.pgmigrations` (applied migrations, in its own schema `migrations`), row-level security policies (`\d+ <table>` in psql).
- **Healthy:** `infra:check` (`pg_isready` inside the container). A service's `/health/ready` also checks its database and that row-level security holds for its runtime role.

### Redis — web sessions

- **For:** the web app's server-side sessions and pending logins ([ADR 0008](adr/0008-redis.md)).
- **In this project:** ACL with the default user off. User `admin` for administration, user `web` limited to keys `saas-foundation:web:*` and a list of commands. Sessions are encrypted (AES-256-GCM) before they are stored. `maxmemory 256mb` with `noeviction`: when full, Redis refuses writes instead of dropping sessions.
- **Address:** `127.0.0.1:15379`. No web UI.
- **Healthy:** `infra:check`. If Redis is down, nobody is signed in.

### RabbitMQ — events

- **For:** events between services ([ADR 0012](adr/0012-messaging-outbox-inbox-and-dead-letters.md)).
- **In this project:** one topic exchange, `events`. Each consumer has three queues: `<service>.<consumer>`, `<service>.<consumer>.retry` and `<service>.<consumer>.dlq`. Every service has its own broker user, which may publish only its own event types. `infra/rabbitmq/provision.sh` creates the users after every `infra:up`. The broker refuses a message over 72 KiB (`infra/rabbitmq/rabbitmq.conf`; it reads the file at start, so run `pnpm infra:down` and `pnpm infra:up` after changing it).
- **URL:** management UI <http://localhost:15673>, user `admin`. AMQP on `127.0.0.1:15672`.
- **Look at:** Queues. With `web:dev` running you see `access.tenancy-members`, `entitlement.tenancy-members`, `entitlement.billing-subscriptions`, `audit.events`, `notification.events`, `notification.access-changes`, `sample.tenancy-tenants` and their `.retry` and `.dlq` queues, plus decision-cache queues with random names. A message in a `.dlq` queue needs a person: read it in the UI (Get messages) and the consumer's log. No tool replays dead letters yet.
- **Healthy:** `infra:check`, and the UI's Overview shows no alarms.

### Mailpit — email

- **For:** catching every email the notification service and Keycloak send, invitations included: open one to follow its link to the web app's accept page. Nothing leaves your machine.
- **In this project:** SMTP on `127.0.0.1:15025` without TLS (the local services set `SMTP_REQUIRE_TLS=false`), sender `notifications@example.test`.
- **Real emails instead:** set both `RESEND_API_KEY` and `RESEND_EMAIL_FROM` in your `.env`, then run `pnpm infra:up` and start the app again. The notification service and Keycloak then send through Resend, and `infra:up` shows the provider in its list. Use a key with sending access only, and keep click tracking off for the domain: the emails carry secret links. Empty both to go back. `pnpm resend:check` tests the service's side of it, not Keycloak's, without emailing anyone. `pnpm web:e2e` always uses Mailpit, and leaves Keycloak on it until the next `infra:up`, `web:dev` or `web:start` ([ADR 0048](adr/0048-email-provider-port-and-resend.md)).
- **URL:** <http://localhost:15026>. No login.
- **Healthy:** <http://localhost:15026/readyz> answers 200.

### OpenTelemetry Collector — the telemetry entrance

- **For:** receiving traces, logs and metrics from the services and the web app, and forwarding them.
- **In this project:** `infra/otel-collector/config.yaml`. OTLP gRPC on `15317`, OTLP HTTP on `15318`. Pipeline: memory limiter, batch, then traces to Tempo, logs to Loki, metrics to Prometheus; optionally also all three to [Grafana Cloud](#grafana-cloud-optional).
- **URL:** none to open.
- **Healthy:** no health check of its own. `pnpm infra:test` proves the path to Loki. `pnpm infra:logs otel-collector` shows export errors. Its own metrics (port 8888, on the compose network only) are scraped by Prometheus as job `otel-collector`: `otelcol_exporter_sent_spans`, `otelcol_exporter_sent_log_records` and `otelcol_exporter_sent_metric_points` per `exporter`, and `otelcol_exporter_send_failed_*` once a send fails ([ADR 0029](adr/0029-template-versions-in-a-pnpm-catalog-and-delivery-checks.md)).

### Prometheus — metrics

- **For:** metrics and alert queries.
- **In this project:** receives the services' metrics over OTLP from the collector (every 15 s locally) and scrapes RabbitMQ (including per-queue depth), Keycloak, Tempo, Loki, the collector and itself every 15 s (`infra/prometheus/prometheus.yaml`). The tenant is never a metric label.
- **URL:** not published. Use Grafana → Explore → Prometheus.
- **Healthy:** `infra:check` says `healthy`.

### Loki — logs

- **For:** the services' log lines.
- **In this project:** every log line is JSON from Pino, with `requestId`, `tenantId` and `correlationId` where known, and secrets redacted. The web app's logs are not in Loki yet (deferred; see [Using the foundation](using-the-foundation.md#deferred)).
- **URL:** not published. Grafana → Explore → Loki. Example query: `{service_name="access"} | tenantId="<tenant id>"`.
- **Healthy:** `pnpm infra:test`. Loki refuses writes when its disk is over 90 % full.

### Tempo — traces

- **For:** traces: one request through the web app, the services and the event consumers.
- **URL:** not published. Grafana → Explore → Tempo, search by trace id or by service name.
- **Healthy:** `infra:check` shows it running; traces arriving in Explore is the real test.

### Grafana — the window onto all three

- **For:** dashboards, alert rules and Explore over Prometheus, Loki and Tempo.
- **In this project:** everything is provisioned from files in `infra/grafana/provisioning` (data sources, the dashboard, alert rules). The UI cannot save changes to them. Anonymous access and sign-up are off. Traces link to their logs. The Prometheus data source is set up to link exemplars to Tempo, but Prometheus runs without exemplar storage and no panel asks for exemplars, so expect no metric-to-trace links (unverified in the UI).
- **URL:** <http://localhost:15300>, user `admin`.
- **Healthy:** <http://localhost:15300/api/health> answers `{"database":"ok",…}`.

### Grafana Cloud (optional)

- **For:** seeing the same traces, logs and metrics in a hosted Grafana, next to the local one. Off unless you turn it on ([ADR 0028](adr/0028-optional-export-to-grafana-cloud.md)).
- **In this project:** the collector also sends every signal to Grafana Cloud's OTLP gateway (`infra/otel-collector/grafana-cloud.yaml`, added by `infra/compose.grafana-cloud.yaml`). The local Tempo, Loki, Prometheus and Grafana work exactly as before. Services and the web app are not changed. Prometheus's own scrapes (RabbitMQ, Keycloak, Tempo, Loki) stay local.
- **Turn it on:**
  1. In the Grafana Cloud portal, open your stack's OpenTelemetry tile (Configure). Note the OTLP endpoint and the instance ID, and create a token there. The token needs the scopes `metrics:write`, `logs:write` and `traces:write`, and no read scope ([access policies](https://grafana.com/docs/grafana-cloud/security-and-account-management/authentication-and-permissions/access-policies/)). Which scopes the tile gives by default is unverified, so check them. A token created with only the three write scopes was enough for all three signals (seen on 2026-12-28; its scopes were not read back).
  2. Set all three in your `.env` (`pnpm env:init` adds the keys, empty): `GRAFANA_CLOUD_OTLP_ENDPOINT` (for example `https://otlp-gateway-<region>.grafana.net/otlp`), `GRAFANA_CLOUD_INSTANCE_ID`, `GRAFANA_CLOUD_API_TOKEN`. Never put them anywhere else.
  3. `pnpm infra:up`. It prints `Grafana Cloud export on`.
- **Turn it off:** empty all three, then `pnpm infra:up` (prints `off`). With only some of them set, a value with spaces around it, or an endpoint that is not `https`, `pnpm infra:up` stops with a message naming the keys. `infra:down`, `reset` and `logs` still work then. In CI (`CI=true`), `infra:up` refuses to start when the keys are set.
- **What leaves your machine:** spans with routes and requested tenant ids, SQL text without parameter values, database names (silo databases carry the tenant id), the services' redacted log lines with tenant and request ids, error messages, and metrics every 15 s. Test runs (`web:e2e`, `infra:test`) go out too. Any local process can send to the collector, and that goes out under your token. Decide all this before turning it on, and give the token only write rights and an expiry ([ADR 0028](adr/0028-optional-export-to-grafana-cloud.md)).
- **Healthy:** in the local Grafana → Explore → Prometheus, `otelcol_exporter_sent_spans{exporter="otlphttp/grafana_cloud"}` (and `…_sent_log_records`, `…_sent_metric_points`) grows like the local exporters' counters, and `otelcol_exporter_send_failed_spans{exporter="otlphttp/grafana_cloud"}` has no data. `pnpm infra:logs otel-collector` shows `Exporting failed` for `otlphttp/grafana_cloud` when the endpoint or the token is wrong (401 for a wrong instance ID or token, 403 for a missing scope; unverified which code Grafana sends for which case). The local exporters keep working meanwhile.
- **In your stack:** Explore, within a minute. Traces data source: TraceQL `{resource.service.name="tenancy"}`; a trace has spans such as `GET /…` with `http.*` and `db.*` attributes. Logs data source: `{service_name="notification"}` shows the notification service's log lines. Prometheus data source: `http_server_request_duration_seconds_count{job="saas-foundation/tenancy"}` (the job is `<project name>/<service>`, [ADR 0032](adr/0032-complete-project-rename.md)). Data source names differ per stack; pick the stack's traces, logs and Prometheus ones. All three showed data on 2026-12-28 (ADR 0028).
- **Not in CI:** the workflows use no secret but `GITHUB_TOKEN` ([ADR 0018](adr/0018-releases-images-and-secret-sources.md)), so a GitHub secret would not be read.

## Service health endpoints

Every service answers, without a token:

| Endpoint            | Means             | Answer                                  |
| ------------------- | ----------------- | --------------------------------------- |
| `GET /health/live`  | The process runs. | 200                                     |
| `GET /health/ready` | It can serve.     | 200 or 503, with `{"status", "checks"}` |

Readiness checks the database and that row-level security holds for the runtime role (`rowSecurity`). The audit service also checks `appendOnly`. Example, with `pnpm web:dev` running:

```sh
curl http://127.0.0.1:15401/health/ready
# {"status":"ok","checks":{"database":"ok","rowSecurity":"ok"}}
```

Ports: tenancy 15400, access 15401, sample 15402, entitlement 15403, audit 15404, notification 15405, billing 15406. Every response has an `x-request-id` header.

## Following one request

Pick a request in the browser, for example deleting a role on a workspace's roles page. A deletion changes decisions, so the access service publishes an event, and the trace reaches a consumer. Then:

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as web (BFF)
  participant T as tenancy
  participant A as access
  participant Q as RabbitMQ
  participant S as sample
  B->>W: DELETE /api/tenants/{slug}/roles/{roleId}
  W->>T: GET /tenants/{slug} (membership check)
  W->>A: DELETE /v1/tenants/{id}/roles/{roleId}
  A->>A: delete role + write outbox row, one transaction
  A-->>Q: relay publishes access.role.changed.v1
  Q-->>S: sample consumes it ("process access event")
  Note over W,S: all spans share one trace id
```

1. **Trace.** Grafana → Explore → Tempo. Search for service `web` and a recent trace, or paste a trace id. You see spans of `web`, `tenancy`, `access` and, for events, the consumers. Spans carry `tenant.id`.
2. **Logs.** From a span, follow the link to logs (Tempo → Loki), or query Loki: `{service_name="access"} | tenantId="<tenant id>"`. Every request line also has its `requestId`.
3. **Metrics.** The "Services overview" dashboard shows request rate, 5xx share and p95 latency per service. Use it to find the time and service of a problem, then search Tempo for that service and time.

The web app ignores an incoming `traceparent` header unless `WEB_TRUST_INCOMING_TRACE=true`, which only `web:e2e` sets. Details: [ADR 0017](adr/0017-observability-end-to-end.md).

## Dashboard and alerts

**Dashboard** "Services overview" (folder SaaS Foundation, the project's display name; <http://localhost:15300/d/services-overview>; it asks you to sign in first):

- Requests per second, per service
- Server errors (5xx share)
- Latency, 95th percentile
- Messages waiting, per queue
- Dead letters, per queue
- Logs, filtered by the tenant id typed at the top

**Alert rules** (folder SaaS Foundation, Alerting → Alert rules):

| Rule                    | Fires when                                                           |
| ----------------------- | -------------------------------------------------------------------- |
| Dead letters waiting    | any `*.dlq` queue holds a message for 5 minutes; one alert per queue |
| Server errors above 5 % | a service's 5xx share stays above 5 % for 10 minutes                 |

No contact point is provisioned, so locally the rules only show their state. A product adds its own with its hosting.

## Every `pnpm` command

Run them from the repository root. Docker means Docker Desktop must be running; Stack means `pnpm infra:up` first.

### Everyday

| Command                                      | When                                                                                                                                                                                                 | Needs                                         |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `pnpm install`                               | After cloning or pulling                                                                                                                                                                             | —                                             |
| `pnpm verify`                                | Before you call any change done. Format check, lint, typecheck, unit tests, and the name, workflow, template, dependency and secret-source checks. CI runs it too.                                   | —                                             |
| `pnpm format` / `pnpm format:check`          | Fix formatting (Prettier), or only check it, as `verify` does                                                                                                                                        | —                                             |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` | One part of `verify`, through Turbo                                                                                                                                                                  | —                                             |
| `pnpm test:integration`                      | After changes to `packages/db`, `packages/auth`, `packages/testing`, a service, `apps/web` or `infra/`. Testcontainers; four packages at a time ([ADR 0033](adr/0033-test-load-and-time-limits.md)). | Docker                                        |
| `pnpm ui:test`                               | After changes to `packages/ui` or `packages/design-tokens`: component tests in a browser, theme swap, accessibility (axe)                                                                            | Chromium for Playwright (see Getting started) |

### Local stack

| Command                                                                                         | When                                                                                                                                                                                                                                                                                                                      | Needs                                                        |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `pnpm env:init`                                                                                 | First setup, and after pulling new keys                                                                                                                                                                                                                                                                                   | —                                                            |
| `pnpm infra:up`                                                                                 | Start the stack                                                                                                                                                                                                                                                                                                           | Docker, `.env`                                               |
| `pnpm infra:check [seconds]`                                                                    | Is every container ready? Waits up to 120 s by default                                                                                                                                                                                                                                                                    | Docker, `.env`                                               |
| `pnpm infra:test`                                                                               | Integration tests against the running stack: roles, isolation between databases, tokens, data sources, the log path to Loki, the dashboard and alerts, the login theme and its realm settings. Run after changes to `infra/` or the Keycloak realm                                                                        | Stack                                                        |
| `pnpm infra:provision`                                                                          | After adding a service or a password; idempotent, keeps data                                                                                                                                                                                                                                                              | Stack                                                        |
| `pnpm infra:logs [--full] [container ...]`                                                      | Last 200 lines per container; `--full` for every line                                                                                                                                                                                                                                                                     | Docker                                                       |
| `pnpm infra:down`                                                                               | Stop, keep data                                                                                                                                                                                                                                                                                                           | Docker                                                       |
| `pnpm infra:reset --yes`                                                                        | Stop and delete all local data, for example after a realm change                                                                                                                                                                                                                                                          | Docker                                                       |
| `pnpm web:dev`                                                                                  | Services and web app, development mode                                                                                                                                                                                                                                                                                    | Stack                                                        |
| `pnpm sentry:check`                                                                             | Send one test error to the Sentry project of `.env`'s `SENTRY_DSN`; prints `sent` or why not, never the DSN ([ADR 0029](adr/0029-template-versions-in-a-pnpm-catalog-and-delivery-checks.md))                                                                                                                             | `.env` with `SENTRY_DSN`                                     |
| `pnpm resend:check`                                                                             | Send the notification service's emails through the real Resend, to `delivered@resend.dev` and `bounced@resend.dev` only; a failure shows Resend's error code, never the key ([ADR 0048](adr/0048-email-provider-port-and-resend.md))                                                                                      | Docker; `.env` with `RESEND_API_KEY` and `RESEND_EMAIL_FROM` |
| `pnpm web:start`                                                                                | Services and web app, production build                                                                                                                                                                                                                                                                                    | Stack                                                        |
| `pnpm web:e2e`                                                                                  | Playwright tests against the stack; provisions the e2e tenants and makes a new user without a tenant (`e2e-signup-<time>`) for the self-service test. Run after changes to `apps/web`, `packages/auth`, `packages/web-core`, `packages/telemetry`, `packages/http`, `packages/authz`, the services, the realm or `infra/` | Stack, Chromium for Playwright                               |
| `pnpm cli tenant create --slug <slug> --name <name> --owner <user id> [--placement pool\|silo]` | Provision a tenant                                                                                                                                                                                                                                                                                                        | Stack, `web:dev` running                                     |
| `pnpm cli tenants list [--limit <1-100>] [--after <slug>]`                                      | Every tenant in any status, by slug, a page at a time. Like every operator action below: as the operator's own Keycloak client `operator-service`, recorded in each tenant's audit trail, one JSON line out ([ADR 0038](adr/0038-operator-actions-as-a-service-client.md))                                                | Stack, `web:dev` running                                     |
| `pnpm cli tenant show --tenant <slug\|id>`                                                      | One tenant: id, slug, name, placement, status                                                                                                                                                                                                                                                                             | Stack, `web:dev` running                                     |
| `pnpm cli members list --tenant <slug\|id>`                                                     | A tenant's members, oldest first                                                                                                                                                                                                                                                                                          | Stack, `web:dev` running                                     |
| `pnpm cli plan show --tenant <slug\|id>`                                                        | A tenant's plan, features and usage                                                                                                                                                                                                                                                                                       | Stack, `web:dev` running                                     |
| `pnpm cli plan change --tenant <slug\|id> --plan <plan>`                                        | Put a tenant on a plan of the catalog; recorded even when it was on it already                                                                                                                                                                                                                                            | Stack, `web:dev` running                                     |

### Copy, rename, generate

| Command                                                                                         | When                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm project:init --name <kebab> [--scope @kebab] [--display-name "<Name>"] [--port-base <n>]` | Rename a fresh copy                                                                                                                                      |
| `pnpm project:remove-sample`                                                                    | Delete `examples/sample` from a copy; then `pnpm install`                                                                                                |
| `pnpm service:new <name> [--example]`                                                           | New service from the template                                                                                                                            |
| `pnpm copy:drill`                                                                               | Prove the whole copy workflow in a temporary directory (CI runs it)                                                                                      |
| `pnpm template:link`                                                                            | Once after install: let the editor resolve `tooling/service-template` ([ADR 0022](adr/0022-editor-resolution-of-the-service-template.md))                |
| `pnpm keycloak:theme`                                                                           | After a change of `tokens.json` or the email layout: regenerate the login page's stylesheet and Keycloak's email templates (`verify` fails until you do) |

### Checks that `verify` already runs

| Command                     | Checks                                                                                                                      |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check:names`          | Package names match `project.config.json`                                                                                   |
| `pnpm check:workflows`      | GitHub Actions pinned by commit SHA, workflow rules, Dockerfiles (base by digest, final stage `runtime` with `apk upgrade`) |
| `pnpm check:template`       | `examples/sample` equals the template rendered for `sample`                                                                 |
| `pnpm check:deps`           | Layer and boundary rules (dependency-cruiser)                                                                               |
| `pnpm check:secret-sources` | Secrets come only from the generated `.env` and `GITHUB_TOKEN`                                                              |

### Security and releases

| Command                                       | When                                                                                                                                                                           | Needs  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| `pnpm secrets:scan` / `pnpm secrets:selftest` | Scan the repository for secrets with gitleaks; the selftest proves the scanner finds a planted fake                                                                            | Docker |
| `pnpm images:scan` / `pnpm images:selftest`   | Build the service images, write SBOMs, fail on a CRITICAL vulnerability with a fix (Trivy). After changes to Dockerfiles, `services/` dependencies or `tooling/scripts/src/ci` | Docker |
| `pnpm changeset`                              | Describe a change for the next version                                                                                                                                         | —      |
| `pnpm images:push`, `pnpm release:check-tag`  | Used by the release workflow on a pushed tag; not for local use                                                                                                                | CI     |
