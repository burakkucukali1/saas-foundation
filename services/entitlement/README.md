# entitlement service

Entitlement and metering (docs/adr/0019): which plan each tenant is on, the features and limits that
plan gives, and the usage counted against those limits. Made with `pnpm service:new` from
`tooling/service-template` (docs/adr/0007).

## The catalog

Plans, features and meters are defined in code, in `src/domain/catalog.ts`, like the permission
catalog: reviewed like code and the same in every environment. The plans here are examples; a copied
product replaces them with its own.

| Plan         | Features                     | `members` | `api-calls` (a month) |
| ------------ | ---------------------------- | --------- | --------------------- |
| `free`       | none                         | 3         | 1,000                 |
| `solo`       | none                         | 1         | 1,000                 |
| `team`       | `custom-roles`, `api-access` | 10        | 50,000                |
| `standard`   | `custom-roles`, `api-access` | 25        | 100,000               |
| `enterprise` | `custom-roles`, `api-access` | unlimited | unlimited             |

- Every tenant is on the default plan, `free`, until an operator puts it on another, or the billing
  service reports a subscription (`team` is the plan billing sells, docs/adr/0037).
- A downgrade removes nobody: a tenant above the new limit keeps its members, `limit.reached` is
  published, and new members are refused until it is below the limit again (docs/adr/0024).
- A tenant on a key the catalog no longer has is on the default plan. Never reuse a removed key.
- Two kinds of meter:
  - a **gauge** is a current amount the service observes. `members` is kept from the tenancy
    service's `tenancy.member.added.v1` and `tenancy.member.removed.v1`. The tenancy service does not
    ask before adding a member, so the gauge can go past its limit;
  - a **monthly** counter adds up recorded usage within a calendar month (UTC).

## API

| Operation                              | Permission                      | Answers                                                                 |
| -------------------------------------- | ------------------------------- | ----------------------------------------------------------------------- |
| `GET /tenants/{id}/entitlements`       | `entitlement.entitlements.read` | plan, features, and each meter's limit and usage                        |
| `GET /tenants/{id}/features/{feature}` | `entitlement.entitlements.read` | `{ feature, enabled }`; 404 for a feature the catalog lacks             |
| `POST /tenants/{id}/usage/{meter}`     | the measuring service's token   | records `{ quantity }` if the limit allows all of it, otherwise **409** |

- Deny by default (docs/adr/0013): every route but `/health/*` needs an access token (401 without),
  and the access service decides each operation's permission in the tenant of the path (403 when
  not allowed, 503 when it gives no answer).
- Only the service a meter names in the catalog (`recordedBy`) records its usage, with its own token
  (docs/adr/0034, 0068): a user gets 403, the owner included. The example `gateway` does not exist.
- A recording is all or nothing: a quantity that would pass the limit records nothing.
- Gauges cannot be recorded (422), and unknown meters are 404.
- No tenant-scoped operation changes a plan: a tenant's users must not choose their own plan.

## Operator endpoints (docs/adr/0038)

`GET /operator/tenants/{tenantId}/entitlements` and `PUT /operator/tenants/{tenantId}/plan` answer
only the operator's own Keycloak client, `operator-service`. Every other token gets 403, a user's
included. Each call records `entitlement.operator.acted.v1` (`{action, operator}`) in the
transaction of the read or the plan change, so the audit service keeps it in the tenant's trail. A
plan change is recorded even when the tenant was on that plan already. `pnpm cli plan show|change`
calls them.

## Break-glass CLI

When the services are down, this CLI changes a plan straight in the database. Its
event names the command (`entitlement-cli`), not a person; prefer `pnpm cli plan change`.

```sh
node src/cli.ts plan assign --tenant <tenant id> --plan <free|solo|team|standard|enterprise>
```

- It needs `DATABASE_URL` (the app role) only.
- It writes the plan and `entitlement.plan.changed.v1` in one transaction; the running service's
  outbox relay publishes the event.
- It prints one JSON line, `{"plan","previousPlan","changed"}`.
- Exit codes: 0 done, 1 failed, 2 refused (usage, or a plan the catalog lacks).
- Billing's subscription events take the same decision (`decidePlanAssignment`); the admin console
  (later) will too. A later subscription event overrides an operator's plan, and the other way round.

## Events

Published through the outbox (contract v1 in `packages/contracts/src/entitlement-v1.ts`; copies in
`src/application/events.ts`, kept equal by `test/contracts.test.ts`):

| Type                           | Payload                                         | When                                                                |
| ------------------------------ | ----------------------------------------------- | ------------------------------------------------------------------- |
| `entitlement.plan.changed.v1`  | `plan`, `previousPlan`, `actor` (docs/adr/0066) | an operator or a subscription put the tenant on another plan        |
| `entitlement.limit.reached.v1` | `meter`, `limit`, `used`, `periodStart` (opt)   | a meter's usage crossed its limit (from below), also by a downgrade |

Consumed:

- the tenancy service's membership events (consumer `tenancy-members`), for the members gauge. Each
  subject's last applied version is kept, so a late event changes nothing;
- the billing service's `billing.subscription.changed.v1` (consumer `billing-subscriptions`): the
  tenant goes on the subscription's plan, or on the default plan once it ended. Each tenant's last
  applied version is kept (`subscription_versions`), so a late event changes nothing. A plan the
  catalog lacks goes to the dead-letter queue;
- the tenancy service's `tenancy.tenant.provisioned.v1` (consumer `tenancy-tenant-plans`): a tenant whose
  origin is `self-service` starts on `SELF_SERVICE_PLAN` (`solo`) unless it has a plan already,
  without a `plan.changed` event (docs/adr/0039). An operator's tenant stays on the default plan.

## Concurrency

Every write locks what it changes for its transaction, then lets the domain rules decide:

- a recording takes the tenant row (`tenant_entitlements`) shared, then locks the counter row
  (`usage_counters`);
- a plan change or a membership event locks the tenant row.

Concurrent requests are applied one after another, so a limit is never passed, `limit.reached`
is published once, and a recording decides by the plan a concurrent change committed.

## Tenant data

- Entitlement data is control-plane data: it stays in this service's database for every tenant,
  pool or silo. So the service has no placement consumer and no silo databases.
- Every table has `tenant_id` leading its primary key, and row-level security `ENABLE`d and `FORCE`d
  (`migrations/1766600000000_create-entitlements.sql`).
- Every query runs through `withTenantTransaction`.
- The service refuses to start, and is not ready, if its runtime role could read past row-level
  security.

## Layers

Dependencies point inward only; `pnpm check:deps` enforces it.

| Folder               | Holds                                                        |
| -------------------- | ------------------------------------------------------------ |
| `src/domain`         | the catalog and the usage rules (pure functions)             |
| `src/application`    | use cases and ports (`EntitlementStore`, `MembershipWriter`) |
| `src/infrastructure` | the PostgreSQL adapters of the ports, with the outbox        |
| `src/presentation`   | HTTP operations, event handlers, the CLI's command line      |
| `src/main.ts`        | composition root; `src/cli.ts` is the CLI's composition root |

## Commands

- `pnpm --filter @workspace/entitlement-service test`: unit tests (in-memory store).
- `pnpm --filter @workspace/entitlement-service test:integration`: the PostgreSQL adapters (with
  concurrency) and the built image (Docker).
- `pnpm --filter @workspace/entitlement-service openapi`: regenerate `openapi.json`.

## Running

The image runs the service by default. The migration step uses the same image with
`node src/migrate.ts`, and the operator CLI with `node src/cli.ts`.

| Variable                 | Used by      | Value                                                                |
| ------------------------ | ------------ | -------------------------------------------------------------------- |
| `DATABASE_URL`           | service, CLI | `postgres://entitlement_app:<password>@<host>:5432/entitlement`      |
| `MIGRATION_DATABASE_URL` | migration    | `postgres://entitlement_migrator:<password>@<host>:5432/entitlement` |
| `PORT`, `HOST`           | service      | `3000`, `0.0.0.0` by default                                         |
| `LOG_LEVEL`              | all          | `info` by default                                                    |
| `RABBITMQ_URL`           | service      | `amqp://entitlement:<password>@<host>:5672` (broker user)            |
| `OIDC_ISSUER`            | service      | `<keycloak>/realms/<realm>`, as in the tokens                        |
| `TOKEN_AUDIENCE`         | service      | `api` by default                                                     |
| `ACCESS_URL`             | service      | the access service, such as `http://access:3000`                     |
| `OTEL_*`                 | service      | standard OpenTelemetry variables (docs/adr/0006)                     |

The database, both roles and the broker user come from `infra/` (`SERVICES` lists).
`pnpm web:dev|web:e2e` start the service locally on port `portBase+403`.
