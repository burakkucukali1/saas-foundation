# Architecture

What is where, how the parts talk, and which rules hold them in place. Each section summarizes a decision and links to the ADR that explains why. Terms are in the [glossary](glossary.md).

## Repository layout

```text
apps/web            Next.js web app with its backend-for-frontend (BFF)
services/           platform services: tenancy, access, entitlement, audit, notification, billing
examples/sample     a deletable example service, generated from the template
packages/           shared @workspace/* libraries
infra/              the local Compose stack and its configuration
tooling/            tsconfig, eslint-config, service-template, repository scripts and Claude Code hooks
docs/               this handbook, adr/ (decisions) and stage-log.md
project.config.json the names that change per product: name, scope, portBase
```

It is one pnpm workspace with Turbo ([ADR 0002](adr/0002-monorepo-and-toolchain.md)). Every workspace package is `@workspace/<name>`; services are `@workspace/<name>-service`.

## Services

Each service owns one database and talks to others only through HTTP APIs and events. One exception: the provisioning CLI creates and migrates other services' silo databases with their migrator credentials, an accepted risk in [ADR 0015](adr/0015-tenant-provisioning-saga-and-silo-placement.md).

| Service                  | Owns                                                           | HTTP API (besides `/health/*`)                                                                                                                                                                                                                                                                                             | Publishes                                                                                                                                                                                                                                           | Consumes                                                                                                                                                                                                    | ADR                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------ | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **tenancy**              | Tenant registry, placements (pool or silo), memberships        | `GET /me/tenants`, `GET /tenants/{slug}`, `POST /tenants` (a tenant of one's own), `/tenants/{id}/members` (GET, DELETE `.../{subject}`), `.../invitations` (GET, POST, DELETE `.../{id}`, POST `.../{id}/resend`), `POST /invitations/accept`; operator only: `/operator/tenants`, `.../{slug or id}`, `.../{id}/members` | `tenancy.tenant.provisioned.v1` (from the provisioning saga, with its origin), `tenancy.member.added.v1`, `tenancy.member.removed.v1`, `tenancy.member.confirmed.v1` (once, by a migration), `tenancy.invitation.*.v1`, `tenancy.operator.acted.v1` | `access.membership.applied.v1` (CLI, to confirm the owner)                                                                                                                                                  | [0010](adr/0010-tenancy-and-row-level-security.md), [0015](adr/0015-tenant-provisioning-saga-and-silo-placement.md), [0024](adr/0024-tenant-members-through-tenancy.md), [0035](adr/0035-invite-members-by-email.md), [0038](adr/0038-operator-actions-as-a-service-client.md), [0039](adr/0039-self-service-tenants.md), [0052](adr/0052-members-with-names-and-a-role-on-the-invitation.md) |
| **access**               | Roles, assignments, decisions; who is a member (from tenancy)  | `/v1/tenants/{id}/decisions`, `.../permissions` (of the caller), `.../roles`, `.../assignments`, `.../assignment-checks`, `.../permitted-subjects` (notification only)                                                                                                                                                     | `access.assignments.changed.v1` and `.v2`, `access.role.changed.v1` and `.v2` (version 2: who did what, for audit), `access.membership.applied.v1`                                                                                                  | tenancy member events                                                                                                                                                                                       | [0013](adr/0013-access-and-authorization.md), [0023](adr/0023-role-editing-and-the-permission-choice.md), [0036](adr/0036-role-changes-before-and-after.md), [0052](adr/0052-members-with-names-and-a-role-on-the-invitation.md), [0057](adr/0057-one-owner-and-what-every-member-may-read.md)                                                                                                |
| **entitlement**          | Plans, features, limits, usage                                 | `/tenants/{id}/entitlements`, `.../features/{feature}`, `POST .../usage/{meter}`; plans are assigned by an operator (`PUT /operator/tenants/{id}/plan`) or a subscription                                                                                                                                                  | `entitlement.plan.changed.v1`, `entitlement.limit.reached.v1`, `entitlement.operator.acted.v1`                                                                                                                                                      | tenancy member events (members gauge), the provisioned event (self-service plan), billing subscription events                                                                                               | [0019](adr/0019-entitlement-and-metering.md), [0037](adr/0037-billing-and-the-payment-provider-port.md), [0038](adr/0038-operator-actions-as-a-service-client.md)                                                                                                                                                                                                                             |
| **audit**                | Append-only records of the platform's events                   | `GET /tenants/{id}/audit-records`                                                                                                                                                                                                                                                                                          | —                                                                                                                                                                                                                                                   | tenancy, access, entitlement and billing events                                                                                                                                                             | [0020](adr/0020-audit-records.md)                                                                                                                                                                                                                                                                                                                                                             |
| **billing**              | Subscriptions with a payment provider, invoices, provider refs | `/tenants/{id}/billing`, `.../invoices`, `POST .../checkout-sessions`, `.../portal-sessions`, `.../subscription/cancel` and `resume`; `POST /webhooks/{provider}` (signed)                                                                                                                                                 | `billing.subscription.changed.v1`                                                                                                                                                                                                                   | the provider's webhooks                                                                                                                                                                                     | [0037](adr/0037-billing-and-the-payment-provider-port.md)                                                                                                                                                                                                                                                                                                                                     |
| **notification**         | Notifications, email subscriptions, deliveries, system emails  | `/tenants/{id}/notifications`, `.../email-subscription` (GET, PUT, DELETE), `POST .../invitation-emails` and `.../welcome-emails` (tenancy only), `POST /me/password-reset-emails`, `POST /unsubscribes` (with an email's link)                                                                                            | —                                                                                                                                                                                                                                                   | entitlement events, tenancy member events, access events; asks access who may still read; sends email through Resend or SMTP, password emails through Keycloak's Admin API, and reads account changes there | [0021](adr/0021-notifications.md), [0035](adr/0035-invite-members-by-email.md), [0039](adr/0039-self-service-tenants.md), [0048](adr/0048-email-provider-port-and-resend.md), [0050](adr/0050-settings-area-and-the-account-in-keycloak.md), [0053](adr/0053-two-factor-authentication-in-keycloak.md), [0069](adr/0069-unsubscribe-links-and-emails-that-end-with-the-permission.md)         |
| **sample** (`examples/`) | Notes, as an example slice                                     | `/tenants/{id}/notes`                                                                                                                                                                                                                                                                                                      | `sample.note.created.v1`                                                                                                                                                                                                                            | tenant placements, access events                                                                                                                                                                            | [0003](adr/0003-distribute-foundation-by-copy.md), [0007](adr/0007-service-template.md)                                                                                                                                                                                                                                                                                                       |

Every service except access also consumes the access service's events to forget cached decisions. Each service documents its API in `openapi.json`, generated from its Zod operations, and its details in its own `README.md`.

## Packages

| Package           | Role                                                                                                                                                                                        | Boundary                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `auth`            | Verifies Keycloak access tokens (RS256, issuer, audience, expiry); Express middleware                                                                                                       | No session handling; that lives in the web app        |
| `authz`           | Asks the access service for decisions, caches them 30 s, forgets them on access events, guards operations                                                                                   | Never decides itself                                  |
| `config`          | Parses environment variables with Zod; invalid configuration stops the process                                                                                                              | —                                                     |
| `contracts`       | The permission catalog and the versioned API and event schemas shared between services                                                                                                      | Types and schemas only                                |
| `db`              | Pool, `withTenantTransaction`, forward-only migration runner that runs only as the migrator role                                                                                            | PostgreSQL only                                       |
| `design-tokens`   | `tokens.json`, the single theme: shadcn/ui's `:root` and `.dark` variables (also for a dark system) and Tailwind v4's `@theme inline` block                                                 | Fixed keys; values are validated                      |
| `email-layout`    | The one layout of every email, as HTML and plain text, styled from `tokens.json`; also generates Keycloak's email theme ([0048](adr/0048-email-provider-port-and-resend.md))                | No texts of its own                                   |
| `http`            | Express 5 app builder: request ids, strict Zod bodies, problem+json errors (with a `code` where a client needs it), health endpoints                                                        | No persistence                                        |
| `error-reporting` | Sentry for services and the web app, only with `SENTRY_DSN`; scrubs secrets and personal data from the events (Node frame paths are kept) ([0027](adr/0027-error-reporting-with-sentry.md)) | Apps reach the Node reporter only through `telemetry` |
| `logger`          | Pino with redaction                                                                                                                                                                         | —                                                     |
| `messaging`       | Event envelope, outbox and relay, inbox, retries, dead-letter queues                                                                                                                        | RabbitMQ only                                         |
| `telemetry`       | OpenTelemetry over OTLP; `node --import @workspace/telemetry/register` for services, `instrumentation.ts` for the web app                                                                   | —                                                     |
| `tenancy`         | Per-tenant pool or silo connections, placement read model, silo migrations                                                                                                                  | —                                                     |
| `testing`         | Testcontainers for PostgreSQL, Redis, RabbitMQ, Mailpit and Keycloak                                                                                                                        | Tests only                                            |
| `ui`              | shadcn/ui components (shadcn CLI), styled only by tokens                                                                                                                                    | No literal styles                                     |
| `web-core`        | Typed API client, TanStack Query setup, next-intl helpers, tenant switcher, error fallback                                                                                                  | Shared by product web apps                            |

Shared packages never depend on services or examples. `authz`, `contracts`, `design-tokens`, `email-layout`, `error-reporting`, `messaging`, `tenancy`, `ui` and `web-core` have a `README.md` with their API; the others are documented in their source comments and in their ADRs: [0006](adr/0006-backend-core-packages.md) for most, [0009](adr/0009-authentication.md) for `auth`, [0017](adr/0017-observability-end-to-end.md) for `telemetry`.

## Layers inside a service

Every service follows the same Clean Architecture layout, from `tooling/service-template` ([ADR 0007](adr/0007-service-template.md)):

```mermaid
flowchart TB
  main["main.ts<br/>composition root"] --> pres
  main --> infra
  main --> app
  pres["presentation<br/>HTTP operations, event handlers"] --> app
  infra["infrastructure<br/>PostgreSQL, outbox, SMTP"] --> app
  app["application<br/>use cases, ports, event types"] --> dom["domain<br/>entities and rules"]
```

| Folder               | Holds                                                 | May import                                                                                        |
| -------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `src/domain`         | Entities and rules, plain TypeScript                  | domain only                                                                                       |
| `src/application`    | Use cases and ports (interfaces such as a repository) | domain                                                                                            |
| `src/infrastructure` | Adapters for the ports                                | application, domain, `db`, `messaging`, `tenancy`, `auth` (service tokens), `contracts`, `logger` |
| `src/presentation`   | HTTP operations and handlers, event handlers, OpenAPI | application, domain, `http`, `auth`, `authz`, `messaging` (event handlers), `contracts`, `logger` |
| `src/main.ts`        | Configuration, adapters, server                       | everything                                                                                        |

The application layer may also use `zod`. Only its row is an allow-list in the rules; the other rows describe what services do, and the rules below forbid the rest.

**Enforced by** `pnpm check:deps` (dependency-cruiser, `.dependency-cruiser.mjs`), part of `pnpm verify`:

- `domain-is-pure`, `application-depends-inward`, `adapters-do-not-meet` (infrastructure and presentation never import each other);
- `presentation-has-no-persistence`, `infrastructure-has-no-http`;
- `no-cross-service` (no service imports another), `apps-use-service-apis` (the web app reaches services over HTTP only);
- `pages-get-no-tokens` (web pages import only session and data modules that never return tokens), `apps-report-errors-through-telemetry` (the web app's server reaches the Node reporter only through `@workspace/telemetry/web`);
- `shared-code-does-not-depend-on-services`, `nothing-depends-on-examples`;
- `source-does-not-import-tests`, `source-does-not-use-dev-dependencies`, `no-circular`, `no-unresolvable-in-source`.

The TypeScript rules (strict mode, no `any`, Zod at every boundary, no `enum`) come from `@workspace/tsconfig` and `@workspace/eslint-config`.

## Request flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Web app (BFF)
  participant R as Redis
  participant T as tenancy
  participant S as A service
  participant A as access
  participant P as PostgreSQL
  B->>W: GET /t/acme (session cookie)
  W->>R: load and decrypt session
  W->>T: GET /tenants/acme (Bearer token)
  T-->>W: tenant id, if the user is a member, else 403 (the page shows 404)
  W->>S: GET /tenants/{id}/... (Bearer token)
  S->>S: verify token (auth)
  S->>A: may this user do X in tenant {id}? (authz, cached 30 s)
  A-->>S: allow or deny (403)
  S->>P: query in withTenantTransaction (RLS)
  P-->>S: only that tenant's rows
  S-->>W: JSON
  W-->>B: HTML or JSON
```

The browser never sees a token. The tenant comes from the URL slug, but its id always comes from the tenancy service, which also checks membership.

## Event flow

```mermaid
flowchart LR
  subgraph Publisher service
    UC[use case] -->|one transaction| DB[(table + outbox)]
    DB --> Relay[outbox relay]
  end
  Relay -->|publish under its own broker user| EX{{exchange: events}}
  EX --> Q[queue svc.consumer]
  Q --> C[consumer]
  C -->|failure| RQ[svc.consumer.retry]
  RQ -->|after delay| Q
  C -->|5th failure or invalid| DLQ[svc.consumer.dlq]
  C -->|inbox check + change, one transaction| DB2[(consumer tables + inbox)]
```

- A use case writes its change and the event in **one transaction** (the outbox). A rollback publishes nothing. While the broker is down, events wait.
- The **relay** publishes outbox rows to the topic exchange `events`. Each service has its own broker user and may publish only event types that start with its name; consumers check the publisher.
- A **consumer** handles each event once, in the tenant's transaction, recording it in its **inbox**. A failure is retried after 5 s, five attempts in all, then the event goes to the dead-letter queue. Invalid events go there at once.
- Events are past-tense facts with a version suffix (`.v1`). Change a payload only compatibly, or publish a new version. Do not rely on order; membership events carry a `version` for that.

Details: [ADR 0012](adr/0012-messaging-outbox-inbox-and-dead-letters.md).

## Tenant isolation

A **tenant** is one customer organization. Isolation is enforced in every layer, with PostgreSQL row-level security (RLS) as the last line ([ADR 0010](adr/0010-tenancy-and-row-level-security.md)).

```mermaid
flowchart TB
  URL["/t/{slug}"] -->|tenancy resolves slug, checks membership| ID[tenant id]
  ID --> Authz[access: permission in this tenant?]
  Authz --> Tx["withTenantTransaction<br/>app.tenant_id, transaction-local"]
  Tx --> RLS["RLS policy:<br/>tenant_id = current_setting('app.tenant_id')"]
```

- Every table has `ENABLE` and `FORCE ROW LEVEL SECURITY`. Tenant tables are keyed by `tenant_id uuid NOT NULL` (the tenant registry by its `id`), with a policy on `NULLIF(current_setting('app.tenant_id', true), '')::uuid`. In a tenant transaction, a query that forgets its filter still sees one tenant only.
- A few policies key on other settings for work that spans tenants: the tenancy service lists a user's tenants by `app.subject`, the outbox relay reads by `app.outbox_relay`, and the notification dispatcher reads due deliveries. Each is narrow and documented in its migration.
- The runtime role (`<service>_app`) owns nothing and has no `BYPASSRLS`. A service refuses to start, or stays not ready, if its role could read past RLS. (If the database is unreachable at start-up, it starts and stays not ready until the check passes.)
- **Pool or silo.** A tenant's data lives in the service's shared database (pool) or in a database of its own (silo), chosen at provisioning. Only tenant-data services made from the template (locally: the sample) have silo databases; the platform services keep every tenant in their own database. Services learn placements from `tenancy.tenant.provisioned.v1`; silo tables keep `tenant_id` and RLS. [ADR 0015](adr/0015-tenant-provisioning-saga-and-silo-placement.md).
- Backfills under `FORCE` see no rows; they follow [ADR 0011](adr/0011-data-backfills-under-row-level-security.md).

**Provisioning** is a saga run by `pnpm cli tenant create`: register the tenant, create silo databases if needed, have the access service give the owner the `owner` role (it confirms with `access.membership.applied.v1`), activate. A failure undoes the done steps and marks the tenant failed; a re-run finishes or retries.

**Self-service tenants** run the same saga from the tenancy service's `POST /tenants`: a signed-in user with a verified address, who belongs to no tenant, makes a pool tenant and becomes its owner. The provisioned event names its origin `self-service`, so the entitlement service starts it on `solo`, and the notification service sends a welcome email ([ADR 0039](adr/0039-self-service-tenants.md)).

## Authentication (BFF)

Keycloak signs users in; the web app's server side is the only OIDC client the browser deals with ([ADR 0009](adr/0009-authentication.md)).

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Web app (BFF)
  participant K as Keycloak
  participant R as Redis
  B->>W: GET /auth/login
  W->>R: store sealed pending login (state, nonce, PKCE verifier)
  W-->>B: 303 to Keycloak
  B->>K: sign in
  K-->>B: 303 to /auth/callback?code=…
  B->>W: GET /auth/callback
  W->>K: exchange code (client secret + PKCE)
  W->>R: new session, encrypted (AES-256-GCM)
  W-->>B: __Host- session cookie (random id only)
```

- Tokens stay on the server, in Redis, encrypted. The cookie holds only a random id; it is HttpOnly, Secure, SameSite=Lax.
- Access tokens are refreshed under a per-session lock; refresh tokens rotate and cannot be reused.
- Logout deletes the session first, revokes the refresh token and ends the Keycloak session.
- Services verify the token themselves with `@workspace/auth` (signature, issuer, audience `api`, expiry).
- A service acting on its own behalf uses its own token, from its Keycloak client `<service>-service` (client credentials). An endpoint only one service may call checks it with `requireCallingService` and refuses every user's token; recording usage takes only the service the meter names ([ADR 0068](adr/0068-only-the-measuring-service-records-usage.md)). Calls made for a user keep the user's token ([ADR 0034](adr/0034-service-identities-with-client-credentials.md)).
- The profile stays in Keycloak: the web app's server reads and changes it at Keycloak's Account API with the user's own token. The password email goes through the notification service, whose client may manage the realm's users ([ADR 0050](adr/0050-settings-area-and-the-account-in-keycloak.md)). The tenancy service reads members' names with a client that may only view users, `directory-service` ([ADR 0052](adr/0052-members-with-names-and-a-role-on-the-invitation.md)).
- Two-factor authentication is Keycloak's: it holds the secrets and shows them on its own pages, in the app's theme. The app shows the state and turns it off, after a recent sign-in. The notification service reads the changes from Keycloak's events and emails the user ([ADR 0053](adr/0053-two-factor-authentication-in-keycloak.md)).
- State-changing BFF routes require the app's own `Origin` instead of CSRF tokens, except `/api/unsubscribe`, which reads no cookie and takes only an email's signed link ([ADR 0069](adr/0069-unsubscribe-links-and-emails-that-end-with-the-permission.md)): JSON routes also require `application/json`; the two plain-form routes (`/auth/logout`, `/preferences/locale`) rely on the exact `Origin` match, and the language route also requires form encoding and a small `Content-Length`; the proxy sets a nonce-based Content-Security-Policy ([ADR 0016](adr/0016-frontend-foundation.md)), which allows three style attributes by their hashes, of the checkbox's hidden input ([ADR 0041](adr/0041-shadcn-components-from-the-theme-file.md)) and of the tabs ([ADR 0060](adr/0060-role-names-and-permission-labels-in-every-language.md)).

## Authorization (RBAC)

Deny by default ([ADR 0013](adr/0013-access-and-authorization.md)).

- **Permissions are code.** One catalog, `packages/contracts/src/permissions.ts`, keys `<service>.<resource>.<action>` such as `access.roles.manage`. A key removed from the catalog grants nothing any more.
- **Roles are data**, per tenant, in the access service. The system role `owner` holds every permission. A role has a key that never changes and a name in every language ([ADR 0060](adr/0060-role-names-and-permission-labels-in-every-language.md)); the web app has a label for every permission.
- **Assignments** give one user one role in one tenant, for the whole tenant or for one resource. A member without a role may only read the roles and the members (`MEMBER_PERMISSIONS`, [ADR 0057](adr/0057-one-owner-and-what-every-member-may-read.md)); everything else needs an assignment. Nobody can give the role `owner`. Services ask access, not for memberships. The BFF checks membership through tenancy and gives roles to members only ([ADR 0024](adr/0024-tenant-members-through-tenancy.md)). Nobody can give a role with more than they hold.
- **Every tenant operation names its permission.** A service refuses to start if one names none, or one outside the catalog. Operations about the caller themselves (`/me/…`) and those for one service only check the token instead. Before the handler runs, `authz` asks the access service; the answer is cached 30 s and forgotten within seconds of an access event.

## Observability pipeline

```mermaid
flowchart LR
  Svc[services<br/>Pino + OTel SDK] -->|OTLP| OC[OTel Collector]
  Web[web app<br/>instrumentation.ts] -->|OTLP| OC
  OC -->|traces| Tempo
  OC -->|logs| Loki
  OC -->|metrics| Prom[Prometheus]
  Prom -->|scrape| Infra[RabbitMQ, Keycloak, Tempo, Loki]
  Tempo & Loki & Prom --> Grafana
```

- Services start with `node --import @workspace/telemetry/register`; the web app with Next.js's `instrumentation.ts`.
- The trace context travels in HTTP headers and inside outbox rows, so one trace covers a request and every consumer of its events.
- Log lines carry `requestId`, `tenantId` and `correlationId`; spans carry `tenant.id`. Metrics never carry the tenant.
- Errors (5xx in services, server and browser errors in the web app) go to Sentry only when `SENTRY_DSN` is set, never with tokens, cookies or bodies. Every event carries the service; a service's events also carry the request id, and the tenant id once the operation's permission check has passed. Web events carry the service only. The DSN is public in every page (and in `connect-src`), so set rate limits and inbound filters in the Sentry project ([ADR 0027](adr/0027-error-reporting-with-sentry.md)).
- Optionally the collector also exports all three signals to Grafana Cloud, when the three `GRAFANA_CLOUD_*` keys are set; the local pipelines stay as they are ([ADR 0028](adr/0028-optional-export-to-grafana-cloud.md)).
- Provisioned: one dashboard and two alert rules ([Running and checking](running-and-checking.md#dashboard-and-alerts)). Details: [ADR 0017](adr/0017-observability-end-to-end.md).

## Strategies

| Area            | In one sentence                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ADR                                                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Decisions       | Every architecture decision is an ADR in `docs/adr/`, copied from the template.                                                                                                                                                                                                                                                                                                                                                                                  | [0001](adr/0001-record-architecture-decisions.md)                                                                                              |
| Baseline        | The Phase 1 choices: bounded contexts, Node and TypeScript services, PostgreSQL per service, RabbitMQ, Keycloak, Next.js, OpenTelemetry.                                                                                                                                                                                                                                                                                                                         | [0004](adr/0004-phase-1-architecture-baseline.md)                                                                                              |
| Toolchain       | One pnpm workspace with Turbo, strict TypeScript 6.0.x, Node's type stripping for scripts, no package younger than three days.                                                                                                                                                                                                                                                                                                                                   | [0002](adr/0002-monorepo-and-toolchain.md)                                                                                                     |
| Backend core    | Shared packages for config, logging, HTTP, database and telemetry, so every service starts the same way.                                                                                                                                                                                                                                                                                                                                                         | [0006](adr/0006-backend-core-packages.md)                                                                                                      |
| Testing         | Many Vitest unit tests; fewer integration tests against real PostgreSQL, RabbitMQ, Redis, Keycloak and Mailpit in Testcontainers; few Playwright end-to-end tests for critical flows. Tests are shown to fail when the code they guard is broken.                                                                                                                                                                                                                | No ADR of its own: the rules are in `.claude/rules/testing.md`; the unit and integration split is in [0006](adr/0006-backend-core-packages.md) |
| Security        | Zod at every boundary, parameterized SQL only, least privilege for every role and user, RLS with `FORCE`, tokens never in the browser, secrets only in the generated `.env` and in `GITHUB_TOKEN`.                                                                                                                                                                                                                                                               | [0009](adr/0009-authentication.md), [0010](adr/0010-tenancy-and-row-level-security.md), [0018](adr/0018-releases-images-and-secret-sources.md) |
| CI              | GitHub Actions on every pull request and every push to `main`: verify, UI tests, dependency audit, image scan, secret scan, copy drill, integration tests and the full stack with end-to-end tests.                                                                                                                                                                                                                                                              | [0018](adr/0018-releases-images-and-secret-sources.md)                                                                                         |
| Releases        | Changesets versions; a `v*.*.*` tag is pushed on `main` once the user has confirmed it, and the release workflow scans and pushes the images to GHCR and creates the GitHub release. The rule for the confirmation is in [0014](adr/0014-stage-pull-requests-and-merges.md).                                                                                                                                                                                     | [0018](adr/0018-releases-images-and-secret-sources.md)                                                                                         |
| Supply chain    | Actions pinned by commit SHA, images by digest, install scripts denied by default ([0006](adr/0006-backend-core-packages.md)), a minimum package age, SBOMs and a Trivy gate on CRITICAL vulnerabilities, gitleaks for secrets.                                                                                                                                                                                                                                  | [0002](adr/0002-monorepo-and-toolchain.md), [0018](adr/0018-releases-images-and-secret-sources.md)                                             |
| Local stack     | Docker Compose driven only through `pnpm infra:*`, bound to `127.0.0.1`, hardened containers, generated passwords.                                                                                                                                                                                                                                                                                                                                               | [0005](adr/0005-local-infrastructure.md)                                                                                                       |
| Working process | Work in `stage/*` branches with pull requests; strict rules for what an agent may push and merge. After a squash-merge the stage branch is deleted on GitHub and locally, then `git fetch --prune`, and the next stage starts only when the CI run on `main` is green; a leftover remote stage branch may be deleted with `git push origin --delete stage/<name>`, one per command, only when its pull request from this repository was merged and none is open. | [0014](adr/0014-stage-pull-requests-and-merges.md), [0030](adr/0030-deleting-merged-stage-branches.md)                                         |
| Distribution    | Products start as a copy of this repository, renamed with `pnpm project:init`; no shared runtime package is published.                                                                                                                                                                                                                                                                                                                                           | [0003](adr/0003-distribute-foundation-by-copy.md)                                                                                              |
