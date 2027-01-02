# saas-foundation

A reusable foundation for SaaS products: authentication, tenant handling, authorization, observability, CI and shared building blocks, so no product rebuilds them. Each product starts as a **copy** of this repository (see [ADR 0003](docs/adr/0003-distribute-foundation-by-copy.md)).

Status: Phase 1, version 1.0.0 (what it holds and its known limitations are in [CHANGELOG.md](CHANGELOG.md); tenancy, access, entitlement, audit, notification and billing services; operator actions in `pnpm cli`; self-service tenants; web app with shadcn/ui components from one theme file, a public landing page, the signed-in app area with a collapsible sidebar, a user menu, roles, members by name, invitations with a role, dark and light mode, a language menu (English, German, Turkish), a settings area with profile, password email and two-factor authentication, and a themed login; observability and error reporting, with an optional export to Grafana Cloud; CI, releases and delivery checks; guarded pushes, merges and stage-branch cleanup; a tenant always keeps an owner). See the [stage log](docs/stage-log.md) and [future work](docs/future-work.md).

**New here? Start with the [handbook](docs/README.md):** getting started, running and checking the stack, architecture, using the foundation, and a glossary. What to do later, when a product needs it, is in [future work](docs/future-work.md).

## Prerequisites

- Node.js 26 (see `.nvmrc`)
- pnpm 12 (`npm i -g pnpm`; Node 25+ no longer bundles Corepack)
- Docker with Compose v2 (local infrastructure and secret scan; the full stack needs about 6 GB of RAM and 3 GB of images; give Docker Desktop 8 GB, see [Getting started](docs/getting-started.md#prerequisites))

## Quick start

```sh
pnpm install
pnpm verify

pnpm env:init     # creates .env with generated local secrets (never committed)
pnpm infra:up     # starts the local infrastructure and waits until it is healthy
pnpm infra:test   # integration tests against it
pnpm web:dev      # the web app on http://localhost:15000 (sign in as alice or bob)
```

The password of the fictional users is `LOCAL_TEST_USER_PASSWORD` in `.env`.

## Commands

| Command                      | What it does                                                                                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm verify`                | Format check, lint, typecheck, tests, name, workflow, template, deps and secret checks                                                                   |
| `pnpm test:integration`      | Integration tests with throwaway containers (Testcontainers; Docker must run)                                                                            |
| `pnpm check:workflows`       | GitHub Actions pinned by commit SHA, workflow rules, Dockerfile rules (in `pnpm verify`)                                                                 |
| `pnpm ui:test`               | After changes to `packages/ui` or `packages/design-tokens`: component tests in a browser, theme swap, accessibility (axe)                                |
| `pnpm keycloak:theme`        | After a change of `tokens.json` or the email layout: regenerate the login page's stylesheet and Keycloak's email templates (`verify` fails until you do) |
| `pnpm format`                | Format everything with Prettier                                                                                                                          |
| `pnpm secrets:scan`          | Scan the git history for secrets with gitleaks (Docker)                                                                                                  |
| `pnpm secrets:selftest`      | Prove the scanner detects a planted fake secret                                                                                                          |
| `pnpm check:secret-sources`  | No secret outside the generated `.env` and `GITHUB_TOKEN` (in `pnpm verify`)                                                                             |
| `pnpm images:scan`           | Build the service images, write SBOMs, fail on a CRITICAL with a fix (Trivy in Docker)                                                                   |
| `pnpm images:selftest`       | Prove the image vulnerability gate fails on a known CRITICAL                                                                                             |
| `pnpm changeset`             | Record a change for the next version (see `.changeset/README.md`)                                                                                        |
| `pnpm project:init`          | Rename this copy (`--name <kebab-name> [--scope @kebab-scope] [--display-name "<Name>"] [--port-base <n>]`)                                              |
| `pnpm check:names`           | Check package names against `project.config.json`                                                                                                        |
| `pnpm project:remove-sample` | Delete the deletable samples (`examples/sample`); then `pnpm install`                                                                                    |
| `pnpm copy:drill`            | Copy, rename, remove the samples, install and verify; fails on leftover names                                                                            |
| `pnpm service:new <name>`    | New service in `services/<name>` from the template (`--example`: `examples/`)                                                                            |
| `pnpm check:template`        | Check that `examples/sample` equals the template rendered for `sample`                                                                                   |
| `pnpm template:link`         | Once after install: let the editor resolve `tooling/service-template` (ADR 0022)                                                                         |
| `pnpm check:deps`            | Check dependency rules (layers, no cross-service imports) with dependency-cruiser                                                                        |
| `pnpm env:init`              | Create `.env` from `.env.example` with generated values; re-runs only add keys                                                                           |
| `pnpm infra:up`              | Start the local infrastructure, wait until healthy, print the endpoints                                                                                  |
| `pnpm infra:check`           | Check that every container is running and healthy                                                                                                        |
| `pnpm infra:test`            | Integration tests against the running infrastructure                                                                                                     |
| `pnpm infra:provision`       | Re-run database and broker provisioning (idempotent; after adding a service or password)                                                                 |
| `pnpm infra:logs`            | Last 200 log lines of every container; `--full [service ...]` for every line of some                                                                     |
| `pnpm infra:down`            | Stop the infrastructure (data is kept)                                                                                                                   |
| `pnpm infra:reset --yes`     | Stop and **delete** this project's local data volumes                                                                                                    |
| `pnpm web:dev`               | Web app in development mode against the local infrastructure                                                                                             |
| `pnpm web:start`             | Build the web app and start it in production mode                                                                                                        |
| `pnpm web:e2e`               | Build the web app and run the Playwright tests (infrastructure running)                                                                                  |
| `pnpm sentry:check`          | Send one test error to the Sentry project of `.env`'s `SENTRY_DSN`; prints `sent` or why not, never the DSN                                              |
| `pnpm resend:check`          | Send the emails through the real Resend, to its own test addresses only; needs Docker and `.env` with `RESEND_API_KEY` and `RESEND_EMAIL_FROM`           |
| `pnpm cli tenant create`     | Provision a tenant and its owner (`--slug --name --owner [--placement silo]`)                                                                            |
| `pnpm cli <operator action>` | `tenants list`, `tenant show`, `members list`, `plan show`, `plan change`: audited, as `operator-service` (ADR 0038)                                     |

## Repository layout

```
apps/        web: Next.js web app with its backend-for-frontend (login, sessions)
services/    platform services, generated with pnpm service:new: tenancy (tenant registry, memberships),
             access (roles, assignments, decisions), entitlement (plans, limits, usage),
             audit (append-only records), notification (notifications, email),
             billing (subscriptions through a payment provider's hosted pages)
packages/    shared @workspace/* libraries: config, logger, telemetry, http, db, auth, messaging, contracts,
             authz, tenancy, testing, design-tokens, ui, web-core, error-reporting,
             email-layout
examples/    deletable samples: sample (a service generated from the template)
infra/       local infrastructure: Compose file, Postgres and RabbitMQ provisioning, Keycloak realm, observability
tooling/     tsconfig, eslint-config, service-template, repository scripts and Claude Code hooks
docs/        handbook (docs/README.md), adr/ (architecture decision records), stage-log.md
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

2. **Rename** (updates `project.config.json` and every occurrence of the old names, except `docs/adr/`, `CHANGELOG.md` and `FOUNDATION_BASE`):

   ```sh
   pnpm project:init --name my-product --display-name "My Product" --port-base 16000
   pnpm install
   pnpm format   # new names change line widths
   ```

   This renames the product name everywhere, in each spelling (`my-product`, `my_product`, `MY_PRODUCT`, `myProduct`, `MyProduct`): the Compose project, so containers and volumes stay separate, the Keycloak realm and its file, and the Redis key prefixes. The display name (`--display-name`, else made from the name) replaces the web app's title and the Grafana folder of the dashboard and the alert rules. It also renames the workspace scope and sets the port base. Database and role names and the OpenTelemetry service names are per service, and Keycloak's client ids (`web`, `local-dev-cli`) are fixed, so they don't change; database migrations and `infra/postgres/` are never rewritten, and names that would rewrite database or code words (`tenant-id`, `postgres`, a service's name) are refused. The session cookie (`__Host-<name>-session`), the web app's Redis keys and the OpenTelemetry `service.namespace` of every local service and the web app follow the name at run time (so Prometheus's `job` label is `<name>/<service>`); the Keycloak redirect URIs follow the port base (`WEB_PORT`). `pnpm copy:drill` fails if any old name is left outside those three places ([ADR 0032](docs/adr/0032-complete-project-rename.md)).

3. **Remove the samples** if you do not want them: `pnpm project:remove-sample`, then `pnpm install` (`check:template` then skips; the copy drill still proves the template by generating a service).
4. **Create fresh local configuration:** `pnpm env:init`. Never reuse another project's `.env`.
5. **ADRs:** keep the foundation ADRs; number the product's ADRs after them.
6. **Check everything:** `pnpm verify`, then the first commit, then push to a new **private** repository.
7. **Repository settings** on the new GitHub repository: private visibility, Dependabot alerts on, Actions default workflow permissions read-only.

**Porting a later foundation fix:** in the foundation, `git diff <FOUNDATION_BASE>..<newer-commit>`, apply the relevant part in the product, update `FOUNDATION_BASE`. `CHANGELOG.md` lists what changed.

CI proves this workflow on every change with `pnpm copy:drill`.

## Tenants and row-level security

Every service table is under PostgreSQL row-level security (`ENABLE` and `FORCE`), and every query runs in a transaction scoped to one tenant (`withTenantTransaction` from `@workspace/db`), so a query that forgets its tenant filter still sees only that tenant. A service refuses to start, and is not ready while it runs, if its runtime role could read past row-level security. The tenancy service holds the tenant registry and memberships; a tenant the caller does not belong to answers 403. Details: [ADR 0010](docs/adr/0010-tenancy-and-row-level-security.md); data backfills under `FORCE`: [ADR 0011](docs/adr/0011-data-backfills-under-row-level-security.md).

## Access

Deny by default. Permissions are defined in code, in one catalog (`packages/contracts/src/permissions.ts`, keys `<service>.<resource>.<action>`); roles are data per tenant; an assignment gives a user one role in one tenant, for the whole tenant or for one resource. Every operation of a service names the permission it needs, and runs only when the access service allows the caller that permission in the tenant of the path; a member without a role may only read the roles and the members ([ADR 0057](docs/adr/0057-one-owner-and-what-every-member-may-read.md)), and everything else needs an assignment. Nobody can give the role `owner`. Services cache decisions for 30 seconds and forget them within seconds of the access service's events. Nobody can give a role with more than they hold. Details: [ADR 0013](docs/adr/0013-access-and-authorization.md), [services/access](services/access/README.md) and [packages/authz](packages/authz/README.md).

## Provisioning tenants

`pnpm cli tenant create --slug <slug> --name <name> --owner <user id> [--placement pool|silo]` provisions a tenant as a saga: it registers the tenant, creates and migrates its own databases if it is a silo tenant, has the access service give the owner the `owner` role, and activates it. A failure undoes the steps already done and marks the tenant failed; running the command again finishes, retries or returns the tenant. Services made from the template learn where each tenant lives from the tenancy service's events and route a silo tenant to its own database; a tenant they have not heard of gets 503. The owner step needs the access service running. Details: [ADR 0015](docs/adr/0015-tenant-provisioning-saga-and-silo-placement.md) and [services/tenancy](services/tenancy/README.md).

## Plans and usage

The entitlement service knows which plan each tenant is on, the features and limits that plan gives, and the usage counted against them. Plans, features and meters are defined in code (`services/entitlement/src/domain/catalog.ts`; the plans there are examples). Every tenant starts on the default plan. An operator changes it with `node src/cli.ts plan assign` in the service, and a subscription bought through the billing service changes it too (back to the default plan when the subscription ends; nobody is removed on a downgrade). Services ask `GET /tenants/{id}/features/{feature}` and the service that measures a monthly meter records it with `POST /tenants/{id}/usage/{meter}`, which refuses (409) what would pass the limit, and every user (403). The members count follows the tenancy service's events. Reaching a limit and changing a plan are published as events. Details: [ADR 0019](docs/adr/0019-entitlement-and-metering.md) and [services/entitlement](services/entitlement/README.md).

## Billing

The billing service sells plans through a payment provider behind a port: a fake provider for local runs and tests, and a Stripe adapter that is off unless configured (its API calls are unverified until checked against Stripe's test mode). Owners buy on the provider's hosted checkout page and manage payment in its hosted portal, so no card data reaches the foundation and the web app has no provider SDK. Signed webhooks are verified, recorded once in the inbox, and turned into `billing.subscription.changed.v1`, which the entitlement service applies to the tenant's plan. Details: [ADR 0037](docs/adr/0037-billing-and-the-payment-provider-port.md) and [services/billing](services/billing/README.md).

## Audit records

The audit service records every event of the foundation's services, per tenant, in a table nothing in the app can change: the app role may only insert and read, and triggers refuse updates, deletes and truncation for every role. Each event is checked against its contract and recorded once. Members with `audit.records.read` read them newest first with `GET /tenants/{id}/audit-records` (cursor paging); a workspace's activity page says in the reader's language who did what in the latest ten ([ADR 0061](docs/adr/0061-an-activity-page-that-says-who-did-what.md)). Changes to roles, members and invitations name who made them; for the others the correlation id links a record to the request's logs and trace. Details: [ADR 0020](docs/adr/0020-audit-records.md) and [services/audit](services/audit/README.md).

## Notifications

The notification service turns the entitlement service's plan changes and reached limits into notifications of the tenant, shown on the tenant page to members with `notification.notifications.read`. A member can ask for them by email: the address is the verified one of their account, never typed in. Emails are queued with their state, sent through Resend when its key is set and otherwise over SMTP (locally to Mailpit, which catches them all), retried with backoff and kept as failed after the last attempt or a refusal. The service also sends the invitation, welcome and account-security emails, all in one layout. Details: [ADR 0021](docs/adr/0021-notifications.md), [ADR 0048](docs/adr/0048-email-provider-port-and-resend.md) and [services/notification](services/notification/README.md).

## Events

Services publish past-tense facts (`tenancy.tenant.provisioned.v1`) to one RabbitMQ topic exchange, `events`. An event is written to the service's outbox in the transaction of the change it reports and published by a relay after the commit, so a rolled-back change publishes nothing and events survive a broker outage. Consumers handle each event once (inbox), in its tenant's transaction, with retries and a dead-letter queue per consumer. Each service has its own broker user that may publish only its own event types and use only its own queues. Logs and traces carry the tenant and the correlation id from the request to every consumer. Details: [ADR 0012](docs/adr/0012-messaging-outbox-inbox-and-dead-letters.md) and [packages/messaging](packages/messaging/README.md).

## Releases, images and secrets

Every pull request builds the service images (`services/*`, not the sample), writes their CycloneDX SBOMs and fails on a CRITICAL vulnerability that has a fix; HIGH findings are listed in the job summary. Changesets keeps every package at one version (`.changeset/README.md`). To release, merge `pnpm changeset version`, then push the tag `v<version>` on `main`: the release workflow checks the tag, scans again, pushes `ghcr.io/<owner>/<project>-<service>:<version>` (private) and creates a GitHub release with the SBOMs. Secrets live only in the generated `.env` (environments `local` and `ci`) and, in CI, in the automatic `GITHUB_TOKEN`; `pnpm verify` checks it. Details: [ADR 0018](docs/adr/0018-releases-images-and-secret-sources.md).

## Local infrastructure

Details and reasons: [ADR 0005](docs/adr/0005-local-infrastructure.md); Redis: [ADR 0008](docs/adr/0008-redis.md); authentication and the web app: [ADR 0009](docs/adr/0009-authentication.md); broker users: [ADR 0012](docs/adr/0012-messaging-outbox-inbox-and-dead-letters.md). All ports bind to 127.0.0.1; credentials are in `.env`.

| Endpoint           | Port (portBase 15000) | Notes                                               |
| ------------------ | --------------------- | --------------------------------------------------- |
| Web app            | 15000                 | `pnpm web:dev`; not a container                     |
| Mailpit SMTP / UI  | 15025 / 15026         | catches all outgoing mail                           |
| Keycloak           | 15080                 | realm = project name; fictional users alice and bob |
| Grafana            | 15300                 | Prometheus, Loki and Tempo datasources provisioned  |
| OTLP gRPC / HTTP   | 15317 / 15318         | OpenTelemetry Collector                             |
| Redis              | 15379                 | users `admin`, `web` (keys `<name>:web:*` only)     |
| PostgreSQL         | 15432                 | database per service; `<service>_migrator`, `_app`  |
| RabbitMQ AMQP / UI | 15672 / 15673         | exchange `events`; one user per service; admin UI   |

Each port is `portBase` from `project.config.json` plus a fixed offset, so product copies with different port bases can run side by side.

## Working with Claude Code

`CLAUDE.md` holds the short working agreements; `.claude/rules/` the topic rules; `.claude/agents/` read-only reviewers (architecture, database, security, test). Hooks in `.claude/settings.json` block secret files, format and lint after edits, and run `pnpm verify` before Claude finishes. Hooks are a safety net, not a security boundary.
