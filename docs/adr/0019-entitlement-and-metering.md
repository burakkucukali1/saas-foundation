# 0019. Keep plans in code, tenants' plans and usage in an entitlement service fed by events

- Status: Accepted
- Date: 2026-12-18
- Amended by: docs/adr/0024 (tenancy asks the `members` limit before it adds a member), docs/adr/0035 (it asks before it invites one, and open invitations hold seats), docs/adr/0037 (a billing subscription also changes a tenant's plan, not only an operator), docs/adr/0038 (an operator changes a plan through the entitlement service's API, audited; the database CLI is break-glass), docs/adr/0039 (a self-service tenant starts on `SELF_SERVICE_PLAN`, `solo`, from the provisioned event), [0066](0066-who-acted-in-plan-and-billing-events.md) (`plan.changed` names who acted), [0068](0068-only-the-measuring-service-records-usage.md) (usage is recorded by the measuring service only)

## Context

Stage 12 adds entitlement and metering: plans, the features and limits they give, and usage counters.

- Other services need to ask: does this tenant have feature X, and may it use one more Y?
- Later stages consume what happens here:
  - notifications (Stage 14) tell a tenant it reached a limit;
  - audit (Stage 13) records plan changes;
  - billing (later) will decide plans.
- The owner asked for the stage to be built from the service template and fed by events. Open
  questions take the recommended option, recorded here.

## Decision

### Plans, features and meters are code

- `services/entitlement/src/domain/catalog.ts` defines them, like the permission catalog (ADR 0013): reviewed like code, the same in every environment, and no admin UI is needed before there is one.
- Recommended over plans as data: no product has priced plans yet, and billing (later) will bring the second source that might justify a table.
- The example plans `free` (default), `standard` and `enterprise` are placeholders a product replaces.
- Every plan names a limit for every meter (`null` is unlimited); a test checks it.
- A tenant on a key the catalog no longer has is on the default plan. Removed keys are never reused.

### A tenant's plan changes only through the operator CLI

- `node src/cli.ts plan assign --tenant <id> --plan <key>`, through the use case `assignPlan`.
- There is no HTTP operation for it. Every permission is held by the tenant's `owner` (ADR 0013), so a permission would let owners pick the largest plan. (Amended by ADR 0038: an operator-only operation, `PUT /operator/tenants/{id}/plan`, now does it for `pnpm cli plan change`, audited; this CLI stays as break-glass.)
- The CLI is the first piece of the admin console (CLI first, later). Billing (later) will call the same use case from its events.
- A tenant the service has not heard of is on the default plan: there is no row to create at provisioning, and the provisioning saga (ADR 0015) does not wait for this service. (Amended by ADR 0039: a tenant whose provisioned event names the origin `self-service` starts on `solo`, unless it has a plan already.)

### Two kinds of meter

- **Gauge**: a current amount the service observes. `members` is kept from `tenancy.member.added.v1` and `tenancy.member.removed.v1`.
  - Each subject's last applied membership version is stored, and only a higher one applies. This is the rule access follows (ADR 0015), so a late event changes nothing.
  - The count changes by one for each event that changes a subject's state, under the tenant lock. Recommended over recounting the membership rows on every event, which costs O(members) while the tenant is locked.
  - The tenancy service adds members without asking here, so the gauge can pass its limit. Enforcing it (tenancy asking before it adds) is deferred until members can be invited. **Done in Stage 17** (docs/adr/0024): tenancy reads the limit from `GET /tenants/{id}/entitlements` and counts its own memberships under the tenant lock; the gauge still only reports.
- **Monthly counter**: usage recorded through `POST /tenants/{id}/usage/{meter}`, per calendar month in UTC, named by the month's first day.
  - A recording is all or nothing: if the quantity would pass the limit, nothing is recorded and the answer is 409.
  - Recommended over partial grants, which callers would have to handle.

### Decide in the domain, under a row lock

- The store's writing methods lock what they change, then call a decision function in the same transaction:
  - `recordUsage` takes the tenant's row in `tenant_entitlements` with a share lock (recordings share it), then locks the counter row (an upsert that also locks an existing row);
  - `assignPlan` and the membership writer lock the tenant's row exclusively.
- So a plan change and a recording of the same tenant wait for each other, and each decides by what the other committed. Every path locks the tenant row before a counter row, so there is no deadlock.
- The domain's pure functions (`consume`, `gaugeReachedLimit`) decide. The adapter writes the outcome and its events (outbox) before commit.
- Recommended over a conditional `UPDATE ... WHERE used + $q <= limit`: that is as atomic, but puts the limit rule into SQL and makes the in-memory store a second copy of it.

### Events, contract v1 in `@workspace/contracts`

- `entitlement.plan.changed.v1`: `plan`, `previousPlan`.
- `entitlement.limit.reached.v1`: `meter`, `limit`, `used`, and `periodStart` for a counter.
  - Published once each time usage crosses the limit from below, in the transaction that crossed it.
  - A plan change is such a crossing too: a downgrade that leaves a meter's usage at or above the new limit (and below the old one) publishes `limit.reached` for it with `plan.changed`. Otherwise consumers such as notifications would never hear that a tenant is over its limit.
- The application layer keeps copies of the schemas (it may import only zod). `test/contracts.test.ts` compares them as JSON Schema, as the access service does.
- The contract is shared before anything consumes it, an exception to ADR 0012 (a shared contract when a second service consumes a type): audit (Stage 13) and notifications (Stage 14) consume these events next.
- `plan.changed` carries no actor yet: the CLI has no operator identity. An optional field can be added to v1 compatibly when the admin console or billing has one. (Done in [0066](0066-who-acted-in-plan-and-billing-events.md).)

### Control-plane data stays in the service's database

- Plans and usage are metadata about a tenant, not the tenant's business data. They stay in the entitlement database for every tenant, pool or silo.
- So the service has no placement consumer, no silo pools and no placement migration. Tenant provisioning therefore leaves it out of `SILO_SERVICES`.
- Row-level security still separates tenants (ADR 0010).

### Access

Two permissions in the catalog:

- `entitlement.entitlements.read`: the plan, features, limits and usage;
- `entitlement.usage.record`: record usage. (Removed by [0068](0068-only-the-measuring-service-records-usage.md): only the service that measures a meter records it, with its own identity.)

- Known limitation (closed by [0068](0068-only-the-measuring-service-records-usage.md)): anyone holding `entitlement.usage.record` (every owner, and any role given it) can record usage directly and so use up the tenant's monthly quota. It harms only that tenant, and the counter is not lowered again. Give the permission only to roles that need it; with service identities, recording becomes a service's right, not a user's.
- Features are information only until the service that owns a feature asks: `custom-roles` in the example catalog is not enforced by the access service.

### Web app

- The tenant page shows a plan panel: plan name, and each meter's usage and limit.
- It is rendered on the server from `GET /tenants/{id}/entitlements` (new required `ENTITLEMENT_URL`). It is read only.
- When the service does not answer, the panel says so and the rest of the page works.
- A member without `entitlement.entitlements.read` (every member but the owner, until roles give it) sees no panel: a 403 is not an error.

## Consequences

- Products change plans by editing the catalog and deploying. Tenants on a removed plan fall back to the default plan.
- Existing tenants: the members gauge counts only events published after the service's queue exists. A database with tenants made before this stage shows them with 0 members until their memberships change.
  - A backfill from the tenancy service is deferred: it needs a read model or a replay, and there are no production tenants yet.
- Gauges can exceed limits; consumers of `limit.reached` decide what that means.
- Plan changes queue behind recordings and membership events of the same tenant, and recordings of one meter behind each other. Each is a short transaction.
- Every recording takes the tenant row with a share lock: concurrent recordings of one tenant make PostgreSQL keep a MultiXact, and a burst of membership events holds recordings back. Acceptable at today's rates; if it shows in measurements, a plan version read without the row lock is the alternative.
- Membership rows of removed subjects and counters of past months are kept: the first guard against late events, the second history. Retention is deferred with the inbox's.
- Deferred, for the admin console:
  - a database role of its own for plan changes (today the CLI uses the app role, which may write `plan_key`);
  - a check that the tenant exists: a mistyped tenant id gets a plan and its event.
- Verified by:
  - unit tests of the catalog, the rules, the use cases, the HTTP layer and the CLI's command line;
  - integration tests against PostgreSQL:
    - 20 concurrent recordings never pass the limit and publish `limit.reached` once;
    - 8 concurrent members are counted exactly;
    - 20 concurrent plan assignments form one chain;
    - a recording waits for a plan change in progress, and a plan change for a recording in progress.

    Each fails when its lock is removed (checked by mutation);

  - the image test: migration step, the operator CLI publishing `plan.changed` under the service's broker user, the membership consumer counting a member from a tenancy event;
  - `e2e/plan.spec.ts`: the tenant page shows the plan and usage through the whole local stack.
