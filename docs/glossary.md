# Glossary

Terms a newcomer meets in this repository, in alphabetical order. Links go to where the term matters most.

**ADR (architecture decision record).** A short document that records one decision, its context and its consequences. They live in [`adr/`](adr/). A later decision supersedes or amends one, and says so at its top.

**Append-only.** A table whose rows can be added but never changed or deleted. The audit service's records are append-only, and its readiness check proves it (`appendOnly`).

**Assignment.** A grant of one role to one user in one tenant, for the whole tenant or for one resource. A member without one may only read the roles and the members ([ADR 0057](adr/0057-one-owner-and-what-every-member-may-read.md)); who is a member, the access service hears from tenancy.

**Audience (`aud`).** The claim in a token that names who it is for. Services accept only tokens for the audience `api`.

**BFF (backend-for-frontend).** The server side of the web app. It runs the sign-in, keeps the tokens, and calls the services for the browser, so the browser never holds a token.

**Bounded context.** A part of the system with its own model and vocabulary, owned by one service: tenancy, access, entitlement, audit, notification, billing.

**BYPASSRLS.** A PostgreSQL role attribute that ignores row-level security. No runtime role may have it; services refuse to start, or stay not ready, if theirs does.

**Changeset.** A small file describing a change and its version bump, made with `pnpm changeset`. Changesets turns them into versions and the changelog.

**Composition root.** The one place that wires adapters, configuration and the server together: `src/main.ts` of each service.

**Consumer.** The part of a service that receives events from a RabbitMQ queue and handles each one once.

**Copy-based distribution.** A product starts as a copy of this repository rather than depending on it as a package. See [ADR 0003](adr/0003-distribute-foundation-by-copy.md).

**Correlation id.** An id that ties together the events and log lines caused by one original action (`correlationId` in logs and events).

**CSP (Content-Security-Policy).** A response header that tells the browser which scripts and sources it may load. The web app sets a strict one with a fresh nonce per request.

**Decision.** The access service's answer to "may this user do this in this tenant?": allow or deny. Services cache decisions for 30 seconds.

**Dead-letter queue (DLQ).** A queue for messages that could not be handled: after five failed attempts, or at once if invalid. Named `<service>.<consumer>.dlq`. A person looks at them; an alert fires if one waits 5 minutes.

**Deny by default.** Nothing is allowed unless a permission explicitly allows it.

**Digest pin.** Referring to a container image by its content hash (`@sha256:…`) instead of a tag, so the image cannot change under the same name.

**Entitlement.** What a tenant's plan allows: features and limits. The entitlement service also meters usage against the limits.

**Envelope.** The common wrapper around every event: id, type, tenant, time, correlation id and payload.

**Event.** A past-tense fact one service publishes for others, such as `tenancy.member.added.v1`. The `.v1` is its version.

**Exemplar.** A link from a metric data point to one trace that produced it. The Grafana data source is prepared for them, but the local Prometheus does not store them yet.

**FORCE ROW LEVEL SECURITY.** Makes row-level security apply to the table's owner too. Every tenant table has it.

**Forward-only migration.** A schema change that is never undone by a "down" script; a fix is a new migration.

**Gitleaks.** A tool that scans the repository for committed secrets (`pnpm secrets:scan`).

**GHCR.** GitHub Container Registry, where the release workflow pushes the service images.

**Idempotent.** Safe to run more than once with the same result. Event handlers must be.

**Inbox.** A table in which a consumer records every event it has handled, in the same transaction as its change, so a redelivered event is skipped.

**Membership.** A user belonging to a tenant, held by the tenancy service. Membership events carry a `version` so that late events cannot undo newer ones.

**Migrator role.** The database role `<service>_migrator` that owns the tables and runs migrations. The running service uses the app role instead.

**Monorepo.** One repository holding many packages, here a pnpm workspace built with Turbo.

**OIDC (OpenID Connect).** The sign-in protocol between the web app and Keycloak, here the authorization code flow with PKCE.

**Operator.** Whoever runs the platform, not a member of any tenant. An operator acts through `pnpm cli` as the Keycloak client `operator-service`, on operator-only endpoints, and every action is recorded in the audit trail of the tenant it touched (ADR 0038).

**OTel (OpenTelemetry) and OTLP.** The standard for traces, logs and metrics, and its wire protocol. Services send OTLP to the OTel Collector.

**Outbox.** A table in which a service writes an event in the same transaction as the change it describes. A relay publishes the rows to RabbitMQ afterwards, so no event is lost or sent for a rolled-back change.

**Owner.** The system role that holds every permission in a tenant. Provisioning gives it to the tenant's first user.

**Permission.** A named right such as `access.roles.manage`, defined in code in `packages/contracts/src/permissions.ts`.

**PKCE.** "Proof Key for Code Exchange": a one-time secret that ties a sign-in's start to its end, so a stolen authorization code is useless.

**Placement.** Where a tenant's data lives: pool or silo.

**Pool.** The default placement: the tenant's rows share the service's database with other tenants, kept apart by row-level security.

**Problem details (problem+json).** The standard JSON shape for HTTP errors (RFC 9457) that every service returns. A `code` tells problems with the same status apart ([ADR 0049](adr/0049-toasts-and-problem-codes.md)).

**Provisioning saga.** The multi-step creation of a tenant (register, create silo databases, give the owner role, activate), with compensation when a step fails. Run by `pnpm cli tenant create`, or by `POST /tenants` for a user's own tenant (self-service tenant).

**RBAC (role-based access control).** Rights come from roles, and roles are assigned to users. Here roles are data per tenant and assignments can be scoped.

**Read model.** A service's local copy of another service's data, kept up to date from events, such as the `tenant_placements` table of the services made from the template.

**Realm.** Keycloak's unit of users and clients. Locally: `saas-foundation`.

**Relay.** The loop that reads outbox rows and publishes them to the `events` exchange.

**RLS (row-level security).** A PostgreSQL feature that filters rows by a policy on every query. Here tenant policies compare `tenant_id` with the transaction's `app.tenant_id`; a few narrow policies key on other settings (see [Architecture](architecture.md#tenant-isolation)).

**Role.** A named set of permissions in one tenant, stored in the access service.

**Saga.** A sequence of steps across services where each step has an undo, used instead of a distributed transaction.

**SBOM (software bill of materials).** A list of every package inside an image. `pnpm images:scan` writes one per service image.

**Scope.** What an assignment covers: the whole tenant, or one resource in it.

**Self-service tenant.** A pool tenant a signed-in user with a verified address made for themselves on the app's home (`/app`), while a member of no tenant, through `POST /tenants` and the provisioning saga. They become its owner, it starts on the `solo` plan, and they get a welcome email (ADR 0039).

**Silo.** A placement where a tenant gets its own database in each tenant-data service made from the template (the platform services keep all tenants in theirs), named `<service>_<tenant id as 32 hex digits>`. Its tables still have `tenant_id` and RLS.

**Slug.** The short, URL-safe name of a tenant, as in `/t/acme`. It is only a name to look up; the id comes from the tenancy service.

**Span.** One timed operation in a trace, such as one HTTP request or one handled event.

**Stage.** One step of the foundation's construction, done on a `stage/*` branch and summarized in the [stage log](stage-log.md).

**Tenant.** One customer organization using a product. Users can belong to several tenants. The app and its emails call it a "workspace" ([ADR 0054](adr/0054-one-look-and-the-word-workspace.md)).

**Testcontainers.** A library that starts real PostgreSQL, RabbitMQ, Redis, Keycloak and Mailpit containers for integration tests.

**Token (access, ID, refresh).** Keycloak issues an access token (sent to services), an ID token (proves the sign-in to the web app) and a refresh token (gets new access tokens). Only the BFF holds them.

**Topic exchange.** A RabbitMQ exchange that routes messages by their type pattern. All events go through one, named `events`.

**Trace.** The tree of spans for one request, including the event consumers it caused. Viewed in Tempo through Grafana.

**Trivy.** The vulnerability scanner that fails the image build on a CRITICAL vulnerability that has a fix.

**Turbo.** The task runner that runs lint, typecheck and tests across the workspace with caching.

**`withTenantTransaction`.** The `@workspace/db` function that opens a transaction and sets `app.tenant_id` for that transaction only (`set_config(…, true)`, the same as `SET LOCAL`), so RLS sees one tenant.

**Zod.** The library that validates every external input: HTTP bodies, environment variables, events and files.
