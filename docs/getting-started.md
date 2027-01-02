# Getting started

This guide takes you from a fresh clone to a running web app with all platform services. It also covers stopping, resetting and the problems people have actually hit.

Next steps after this one: [Running and checking](running-and-checking.md) to look inside the stack, [Architecture](architecture.md) to understand it.

## Prerequisites

| Tool           | Version                                     | Notes                                                                                                                |
| -------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Node.js        | 26 (`.nvmrc`; `engines.node` is `>=26.0.0`) | Scripts run TypeScript directly with Node's type stripping. No build step for tooling.                               |
| pnpm           | 12 (`packageManager` pins `pnpm@12.29.0`)   | Install with `npm i -g pnpm@12.29.0` (the version in `packageManager`). Node 25 and later no longer bundle Corepack. |
| Docker Desktop | with Compose v2                             | Runs the local infrastructure, the Testcontainers tests, the secret scan and the image scan.                         |
| Git            | any recent                                  | On Windows, Git Bash works for every command in this handbook.                                                       |

**Docker Desktop memory.** The full stack runs ten containers, plus six services and the web app as local Node processes. Give Docker Desktop at least **8 GB** of memory (Settings → Resources; on WSL 2 the limit comes from WSL's own settings). The root README estimates about 6 GB of RAM and 3 GB of images for the stack. The 8 GB figure is a recommendation with headroom, not a measured minimum.

**Dependency age.** `pnpm-workspace.yaml` sets `minimumReleaseAge: 4320`: pnpm refuses package versions younger than three days. If an install fails for that reason, pin an older version; do not add an exclusion ([ADR 0002](adr/0002-monorepo-and-toolchain.md)).

## First-time setup

```mermaid
flowchart LR
  A[git clone] --> B[pnpm install]
  B --> C[pnpm verify]
  C --> D[pnpm env:init]
  D --> E[pnpm infra:up]
  E --> F[pnpm web:dev]
  F --> G[Sign in at localhost:15000]
```

1. **Clone and install.**

   ```sh
   git clone <repository url> saas-foundation
   cd saas-foundation
   pnpm install
   ```

   Install scripts of a few packages are denied on purpose (`allowBuilds` in `pnpm-workspace.yaml`); pnpm warns about them, which is expected. If you edit `tooling/service-template` in an editor, run `pnpm template:link` once so the editor resolves its imports ([ADR 0022](adr/0022-editor-resolution-of-the-service-template.md)).

2. **Check the repository.** `pnpm verify` runs formatting, lint, typecheck, unit tests and the repository checks. It needs no Docker.

3. **Create your local configuration.** `pnpm env:init` copies `.env.example` to `.env` and replaces every `__GENERATE__` placeholder with a random value. It never prints the values. A second run only adds keys that are new in `.env.example`; it never changes a value you already have. The `SENTRY_*` keys stay empty, which turns error reporting off; set `SENTRY_DSN` in `.env` yourself to turn it on; `pnpm sentry:check` then sends one test event. The `GRAFANA_CLOUD_*` keys also stay empty (no export to Grafana Cloud; see [Running and checking](running-and-checking.md#grafana-cloud-optional)) ([ADR 0027](adr/0027-error-reporting-with-sentry.md)).

4. **Start Docker Desktop** yourself, and wait until it says the engine is running. Nothing in the repository starts it for you.

5. **Start the infrastructure.** `pnpm infra:up` starts the Compose stack, waits up to five minutes until every container with a health check is healthy, provisions the RabbitMQ users, and prints the endpoints. The first run pulls about 3 GB of images.

6. **Install the test browser** (once, for `pnpm ui:test` and `pnpm web:e2e`): `pnpm --filter @workspace/ui exec playwright install chromium` and `pnpm --filter @workspace/web exec playwright install chromium`. CI does the same with `--with-deps`.

7. **Start the services and the web app.** `pnpm web:dev`. It migrates and starts six services as local processes, waits for each one's `/health/ready`, then starts Next.js. Open <http://localhost:15000> and sign in as `alice` or `bob`. The app's cookies belong to `localhost`, so <http://127.0.0.1:15000> redirects there ([ADR 0040](adr/0040-language-switch-applies-on-pick-and-one-local-origin.md)).

**What runs automatically:** database creation, the database roles and grants (Postgres init script), the broker users and permissions (after every `infra:up`), the Keycloak realm import (first start only), service migrations (each `web:dev`, `web:start` and `web:e2e`), the theme CSS generation before `next dev` and `next build`, the Keycloak themes' settings on an existing realm (each `infra:up`), and Keycloak's mail server (each `infra:up`, `web:dev`, `web:start` and `web:e2e`). Not automatic: the login page's stylesheet after a change of `tokens.json` (`pnpm keycloak:theme`; `pnpm verify` fails until you run it).

**What you must do yourself:** install Node, pnpm and Docker Desktop; start Docker Desktop; run `pnpm env:init`; run `pnpm infra:provision` after pulling changes that add a service or a password; and, to see your own tenants, create one (below).

### Your first tenant

A fresh stack has no tenants, so `alice` and `bob` see an empty tenant list. There are three ways to get some:

- **Make one on the app's home:** sign in from the landing page (`/`), which takes you to `/app`. A user who belongs to no tenant sees a form under the empty list. Give a name and an address name (the slug); the tenant opens, you are its owner, it starts on the Solo plan, and Mailpit's web UI shows the welcome email. Only one at a time: the form is gone once you belong to a tenant ([ADR 0039](adr/0039-self-service-tenants.md)).

- **Run the end-to-end tests once:** `pnpm web:e2e` provisions three fictional tenants, `e2e-north` and `e2e-south` owned by `alice`, and `e2e-west` owned by `bob`. They stay after the run.
- **Provision one yourself** while `pnpm web:dev` runs (the owner step needs the access service):

  ```sh
  pnpm cli tenant create --slug acme --name "Acme (fictional)" --owner <user id> [--placement pool|silo]
  ```

  `<user id>` is the Keycloak user id (the token's `sub`), not the username. Sign in as that user and open the account page (`/account`): it shows "User ID". The e2e setup gets it from a token instead (`tooling/scripts/src/web/e2e-fixtures.ts`). The command prints one JSON line with the `tenantId`. Running it again finishes or returns the same tenant. Details: [ADR 0015](adr/0015-tenant-provisioning-saga-and-silo-placement.md).

Then, as an operator, `pnpm cli tenants list` shows it and `pnpm cli plan change --tenant acme --plan team` puts it on another plan. Each action is recorded in the tenant's activity ([ADR 0038](adr/0038-operator-actions-as-a-service-client.md)). After pulling this change, run `pnpm env:init` (new key `OPERATOR_CLIENT_SECRET`) and `pnpm infra:up` (new Keycloak client `operator-service`). The same two commands are needed after pulling Stage 46: the key `NOTIFICATION_CLIENT_SECRET`, the client `notification-service`, and the realm's user profile and account roles ([ADR 0050](adr/0050-settings-area-and-the-account-in-keycloak.md)); and after pulling Stage 48: the key `DIRECTORY_CLIENT_SECRET` and the client `directory-service` ([ADR 0052](adr/0052-members-with-names-and-a-role-on-the-invitation.md)). After pulling Stage 71, run both again: the keys `NOTIFIER_CLIENT_SECRET` and `UNSUBSCRIBE_SECRET` and the client `notifier-service` ([ADR 0069](adr/0069-unsubscribe-links-and-emails-that-end-with-the-permission.md)). After pulling Stage 49, run `pnpm infra:up`: it applies the settings two-factor authentication needs ([ADR 0053](adr/0053-two-factor-authentication-in-keycloak.md)).

## Ports

Every port is `portBase` plus a fixed offset (`tooling/scripts/src/infra/ports.ts`). `portBase` is `15000`, from `project.config.json`. A copy chooses another with `pnpm project:init --port-base <n>`. All host ports bind to `127.0.0.1` only.

| What                      | Port  | Where it runs |
| ------------------------- | ----- | ------------- |
| Web app                   | 15000 | local Node    |
| Mailpit SMTP              | 15025 | container     |
| Mailpit web UI            | 15026 | container     |
| Keycloak                  | 15080 | container     |
| Grafana                   | 15300 | container     |
| OTel Collector, OTLP gRPC | 15317 | container     |
| OTel Collector, OTLP HTTP | 15318 | container     |
| Redis                     | 15379 | container     |
| tenancy service           | 15400 | local Node    |
| access service            | 15401 | local Node    |
| sample service            | 15402 | local Node    |
| entitlement service       | 15403 | local Node    |
| audit service             | 15404 | local Node    |
| notification service      | 15405 | local Node    |
| billing service           | 15406 | local Node    |
| PostgreSQL                | 15432 | container     |
| RabbitMQ AMQP             | 15672 | container     |
| RabbitMQ management UI    | 15673 | container     |

Prometheus, Loki and Tempo publish no host port. You reach them through Grafana.

## Local users and where their credentials live

All users are fictional and exist only locally.

| Login                                      | Username                                | Password is in `.env` under   |
| ------------------------------------------ | --------------------------------------- | ----------------------------- |
| Web app (Keycloak realm `saas-foundation`) | `alice`, `bob` (`@example.test` emails) | `LOCAL_TEST_USER_PASSWORD`    |
| Keycloak admin console                     | `admin` (`KEYCLOAK_ADMIN_USER`)         | `KEYCLOAK_ADMIN_PASSWORD`     |
| Grafana                                    | `admin` (`GRAFANA_ADMIN_USER`)          | `GRAFANA_ADMIN_PASSWORD`      |
| RabbitMQ management UI                     | `admin` (`RABBITMQ_USER`)               | `RABBITMQ_PASSWORD`           |
| PostgreSQL superuser                       | `postgres`                              | `POSTGRES_SUPERUSER_PASSWORD` |
| Mailpit                                    | no login                                | —                             |

Open `.env` in your editor to read a value. Never paste it into a ticket, a chat or a commit. Every service also has its own database and broker credentials in `.env`; the scripts pass them to the processes, so you rarely need them.

## Everyday commands

| Goal                                   | Command                                    |
| -------------------------------------- | ------------------------------------------ |
| Start the infrastructure               | `pnpm infra:up`                            |
| Is every container healthy?            | `pnpm infra:check`                         |
| Services and web app, development mode | `pnpm web:dev`                             |
| Services and web app, production build | `pnpm web:start`                           |
| Services, web app and Playwright tests | `pnpm web:e2e`                             |
| One service only                       | see below                                  |
| Logs of the containers                 | `pnpm infra:logs [--full] [container ...]` |
| Stop the infrastructure, keep data     | `pnpm infra:down`                          |
| Stop and **delete** all local data     | `pnpm infra:reset --yes`                   |

`web:dev` and `web:start` stop the services when you stop them with Ctrl+C. Never run `docker compose` yourself: the scripts set the project name, the env file and the safety checks ([ADR 0005](adr/0005-local-infrastructure.md)).

**One service on its own.** There is no command that starts a single service against the local stack. `pnpm web:dev` starts all of them, which is the supported way. Each service's own tests run without the stack:

```sh
pnpm --filter @workspace/access-service test              # unit tests
pnpm --filter @workspace/access-service test:integration  # Testcontainers, needs Docker
```

The `--filter` names are the `name` fields in each `package.json` (`@workspace/<name>-service`).

## Stop and reset

- `pnpm infra:down` stops the containers and keeps the volumes (databases, Keycloak, broker, Grafana).
- `pnpm infra:reset --yes` stops them and deletes this project's volumes. Use it when the Keycloak realm changed: Keycloak imports the realm only into an empty database. (Some settings are the exception: `infra:up` applies them to an existing realm. They are listed in [running and checking](running-and-checking.md#keycloak--identity).) After a reset, run `pnpm infra:up` again. Your `.env` stays.

## Troubleshooting

These are problems that have actually happened while building the foundation.

| Symptom                                                                                                                                                          | Cause                                                                                                                                                                        | Fix                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine`, or Testcontainers says `Could not find a working container runtime strategy` | Docker Desktop is not running.                                                                                                                                               | Start Docker Desktop and wait until the engine runs.                                                                |
| `pnpm infra:up` times out with `keycloak` unhealthy or restarting                                                                                                | Keycloak rejected the realm file (it refuses unknown fields), or is still starting on a slow machine.                                                                        | `pnpm infra:logs keycloak` shows the error. After fixing the realm: `pnpm infra:reset --yes`, then `pnpm infra:up`. |
| A realm change (client, user, setting) has no effect                                                                                                             | The realm import skips a realm that already exists (`infra:up` re-applies only some settings, listed in [running and checking](running-and-checking.md#keycloak--identity)). | `pnpm infra:reset --yes`, then `pnpm infra:up`.                                                                     |
| Image pulls fail with `toomanyrequests` or `unauthorized`                                                                                                        | Docker Hub rate limits or a temporary registry problem.                                                                                                                      | Wait and retry.                                                                                                     |
| Logs never arrive in Loki; the collector logs `503 Ingester is shutting down`                                                                                    | Loki refuses writes when the disk under its write-ahead log is more than 90 % full.                                                                                          | Free disk space (also inside Docker Desktop's disk). Seen in CI ([ADR 0017](adr/0017-observability-end-to-end.md)). |
| A service fails to start with `EADDRINUSE`                                                                                                                       | A process from an earlier run still holds the port.                                                                                                                          | Stop the old `web:dev` or `web:start`, or the process holding the port.                                             |
| `pnpm install` fails because a version is too new                                                                                                                | `minimumReleaseAge` refuses versions younger than three days.                                                                                                                | Pin an older version.                                                                                               |
| `pnpm` is not found after installing Node                                                                                                                        | Node 25+ ships no Corepack.                                                                                                                                                  | `npm i -g pnpm@12.29.0` (the version in `packageManager`).                                                          |
| A service refuses to start after you pulled changes; `.env` lacks a key                                                                                          | A new service or password was added.                                                                                                                                         | `pnpm env:init` (adds the new keys), then `pnpm infra:provision`.                                                   |
| An edited migration has no effect                                                                                                                                | Applied migrations are never re-run, and their checksums are not kept.                                                                                                       | Write a new migration instead. Migrations are forward-only.                                                         |
| `connect ECONNREFUSED ::1:…` from your own script                                                                                                                | `localhost` resolved to IPv6, while the containers bind `127.0.0.1`.                                                                                                         | Use `127.0.0.1`. The scripts do; Keycloak's issuer keeps `localhost` on purpose, so the URL in tokens is stable.    |
| A Docker command in Git Bash mangles a path like `/etc/...`                                                                                                      | MSYS path conversion.                                                                                                                                                        | Prefix the command with `MSYS_NO_PATHCONV=1`.                                                                       |
| `pnpm infra:*` refuses to run with a remote `DOCKER_HOST`                                                                                                        | Deliberate: the scripts only run against a local engine.                                                                                                                     | Unset `DOCKER_HOST`.                                                                                                |

If something else fails, `pnpm infra:check` tells you which container is unhealthy, and `pnpm infra:logs <container>` shows why.
