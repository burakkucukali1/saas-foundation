# audit service

The audit service keeps an append-only record of the facts the foundation's services publish, per tenant (docs/adr/0020). It was made from `tooling/service-template` with `pnpm service:new audit` (docs/adr/0007).

## What it records

- Every event of the foundation's services, by its newest version, from the `events` exchange. The list is `AUDITED_EVENTS` in `src/presentation/messaging/audit-handlers.ts`, and a test keeps it equal to the event catalogs of `@workspace/contracts`:
  - tenancy: `tenancy.member.added.v1`, `tenancy.member.removed.v1`, `tenancy.tenant.provisioned.v1`, `tenancy.invitation.created.v1`, `tenancy.invitation.accepted.v1`, `tenancy.invitation.revoked.v1` (their subject is the member who invited, the user who accepted, the member who withdrew; no address, docs/adr/0035; a new invitation names the role it offers, docs/adr/0066), `tenancy.operator.acted.v1` (its subject is the operator's client, `operator-service`; docs/adr/0038);
  - access: `access.assignments.changed.v1` and `.v2` (version 2: which role, and who gave or took it; both are recorded, docs/adr/0061), `access.role.changed.v2` (the role's key, names and permissions before and after; docs/adr/0036), `access.membership.applied.v1`. `access.role.changed.v1` is checked and acknowledged but not recorded: version 2 says the same change in full, so each change is recorded once, and its binding stays, so it must not go to the dead-letter queue;
  - entitlement: `entitlement.plan.changed.v1`, `entitlement.limit.reached.v1`, `entitlement.operator.acted.v1` (subject `operator-service`; docs/adr/0038);
  - billing: `billing.subscription.changed.v1`. Its subject and that of `entitlement.plan.changed.v1` is the user or operator who acted (`operator-service`, or `entitlement-cli` for the command on the server), none when the system did (docs/adr/0066).
- Each event is parsed with its contract version. One that does not match goes to the dead-letter queue (`audit.events.dlq`), where it stays for inspection: records hold only facts in their published form.
- A record holds:
  - the event's id, type, correlation id and time;
  - the subject (user) it is about, when the payload names one;
  - the payload;
  - the time it was recorded.
- The source service is the type's first segment. The consumer accepts an event only from the broker user of that name (docs/adr/0012).
- An event is recorded once, however often it is delivered: the inbox and the key `(tenant_id, event_id)` each see to that.
- An event whose id the records already have under another type goes to the dead-letter queue: some service used another's event id, which only a faulty or compromised one does ([ADR 0065](../../docs/adr/0065-event-type-in-the-inbox-key-and-a-size-limit-at-the-broker.md)).
- A new event type is audited once it is added to `AUDITED_EVENTS` (and the test); until then no queue of this service receives it.
- The events about roles, members and invitations name the user who made the change (`changedBy`, `removedBy`, `invitedBy`, `revokedBy`; docs/adr/0061). The others do not. The correlation id ties a record to the request's logs and trace (docs/adr/0017). See docs/adr/0020 for what is deferred.

## Append-only

`audit_records` refuses changes in two ways (`migrations/`):

- **Privileges**: the app role may only `INSERT` and `SELECT`. The migration revokes `UPDATE`, `DELETE` and `TRUNCATE`, and provisioning never grants on existing tables again.
- **Triggers**: `UPDATE`, `DELETE` and `TRUNCATE` fail for every role that runs them, the migrator (owner) included. Another trigger sets `recorded_at` on every insert, so no writer chooses its own recording time.

These guard against the app and against mistakes, not against the owner: a later migration could grant privileges back or drop a trigger. So the service checks both at start-up and in its readiness (`appendOnly`, `src/infrastructure/append-only.ts`). It does not start, and is not ready, while a safeguard is gone.

The integration tests check each safeguard, and the check. Retention is not decided yet: records are kept. A purge, when it comes, is a migration that says so.

## API

| Operation                                              | Permission           |
| ------------------------------------------------------ | -------------------- |
| `GET /tenants/{tenantId}/audit-records?limit=&cursor=` | `audit.records.read` |

- Records come newest first, by the time their event happened (`occurredAt`), then by event id, whichever was recorded first (docs/adr/0063).
- `limit` is 1–100 (default 50).
- `nextCursor` is opaque; pass it as `cursor` for the next, older page. The last page has none, and a cursor this service did not make, or made by an older order, is a 400.
- There is no operation that writes, changes or removes a record.
- Deny by default (docs/adr/0013): every route but `/health/*` requires an access token, and the access service decides on `audit.records.read` in the tenant of the path. Decisions are cached briefly and forgotten through the access service's events (`@workspace/authz`).

## Tenant data

- Audit records are control-plane data: one database for every tenant, pool or silo. There is no placement consumer and no silo database (docs/adr/0020).
- `audit_records` has `tenant_id` leading its key and index, and `ENABLE` and `FORCE ROW LEVEL SECURITY` with the tenant policy. Every query runs in `withTenantTransaction`. A record is written in the consumer's tenant transaction, together with its inbox row.
- The service refuses to start, and is not ready, if its runtime role could read past row-level security (`@workspace/db`).

## Layers

Dependencies point inward only; `pnpm check:deps` enforces it.

| Folder               | Holds                                                                      |
| -------------------- | -------------------------------------------------------------------------- |
| `src/domain`         | The audit record, its order and source                                     |
| `src/application`    | Use cases `record` and `listRecords`; ports `AuditAppender`, `AuditReader` |
| `src/infrastructure` | The PostgreSQL adapters                                                    |
| `src/presentation`   | HTTP operations and handlers (cursor), the event handlers                  |
| `src/main.ts`        | Composition root: configuration, consumer, server                          |

## Commands

- `pnpm --filter @workspace/audit-service test` — unit tests (in-memory adapters)
- `pnpm --filter @workspace/audit-service test:integration` — PostgreSQL adapters and the built image (Docker)
- `pnpm --filter @workspace/audit-service openapi` — regenerate `openapi.json` after changing `src/presentation/http/operations.ts`
- `docker build -f services/audit/Dockerfile .` — the image, from the repository root

## Running

The image runs the service by default; the migration step uses the same image with `node src/migrate.ts`.

| Variable                 | Used by   | Value                                                    |
| ------------------------ | --------- | -------------------------------------------------------- |
| `DATABASE_URL`           | service   | `postgres://audit_app:<password>@<host>:5432/audit`      |
| `MIGRATION_DATABASE_URL` | migration | `postgres://audit_migrator:<password>@<host>:5432/audit` |
| `PORT`, `HOST`           | service   | `3000`, `0.0.0.0` by default                             |
| `LOG_LEVEL`              | both      | `info` by default                                        |
| `RABBITMQ_URL`           | service   | `amqp://audit:<password>@<host>:5672` (broker user)      |
| `OIDC_ISSUER`            | service   | `<keycloak>/realms/<realm>`, as in the tokens            |
| `TOKEN_AUDIENCE`         | service   | `api` by default                                         |
| `ACCESS_URL`             | service   | the access service, such as `http://access:3000`         |
| `OTEL_*`                 | service   | standard OpenTelemetry variables (docs/adr/0006)         |

The database, both roles and the broker user come from `infra/postgres/init/` and `infra/rabbitmq/provision.sh`, which list `audit`. `pnpm web:dev|web:e2e` start the service locally on port `portBase+404`.
