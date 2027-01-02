# 0020. Record the foundation's events in an append-only audit service

- Status: Accepted
- Date: 2026-12-19
- Amended by: docs/adr/0036 (role changes are recorded by version 2, version 1 acknowledged only), docs/adr/0038 (every operator action is recorded: `tenancy.operator.acted.v1`, `entitlement.operator.acted.v1`), [0058](0058-pages-for-members-roles-and-activity-and-one-gate.md) (the latest records have a page of their own), [0062](0062-members-roles-and-activity-in-the-sidebar.md) (in the sidebar, not in the settings), [0061](0061-an-activity-page-that-says-who-did-what.md) (events about roles and members name who acted; the activity page has sentences), [0063](0063-audit-records-in-the-order-of-the-events.md) (the order is by when the event happened, no longer by recording time; the cursor and the index follow), [0066](0066-who-acted-in-plan-and-billing-events.md) (plan and subscription events name who acted)

## Context

Stage 13 adds audit: a lasting record, per tenant, of what happened in it. The facts already exist as events:

- tenancy publishes members added and removed, and tenants provisioned (ADR 0015);
- access publishes changes to roles, assignments and membership (ADR 0013, 0015);
- entitlement publishes plan changes and limits reached (ADR 0019).

The owner asked for an audit service built from the service template and fed by events. Open questions take the recommended option, recorded here.

## Decision

### An audit service that consumes the events, not a library in every service

- `services/audit` consumes the `events` exchange through one consumer (`audit.events`) and writes one record per event.
- Recommended over every service writing its own audit table: one place to read and protect. The events already exist, so the publishers do not change.
- It publishes nothing, so it runs no outbox relay. The template's messaging migration stays unchanged, for the inbox.

### Which events: every foundation event, version 1, by explicit list

- `AUDITED_EVENTS` (`src/presentation/messaging/audit-handlers.ts`) lists every type in `TENANCY_EVENTS`, `ACCESS_EVENTS` and `ENTITLEMENT_EVENTS`, each with its contract payload schema. A unit test keeps it equal to those catalogs.
- Since docs/adr/0036 it also lists the catalogs of newer versions (`ACCESS_EVENTS_V2`). A version that a newer one says in full is still listed, but acknowledged without being recorded, so each fact is recorded once.
- Recommended over binding `#` (every event): the consumer dead-letters types it has no handler for, and the topology binds only listed types. An explicit list keeps each new type a reviewed change.
- A payload that does not match its contract is a permanent error and goes to the dead-letter queue, where it stays for inspection. Recommended over recording it anyway: a record then always holds a fact in its published form.
- The source service is the first segment of the type. The consumer checks that the broker-validated publisher is that service (ADR 0012), so another service cannot claim to be the source. That proves who published an event, not that its facts are true.

### What a record holds

- The event's id, type, tenant, correlation id and time (`occurred_at`), the payload, and the time it was recorded (`recorded_at`).
- It also holds the subject (user) the event is about, when its payload names one. Each entry of the list says where, so no field name is guessed.
- The key is `(tenant_id, event_id)` with `ON CONFLICT DO NOTHING`, besides the inbox: a redelivered event is recorded once. Event ids are stored in lowercase, as PostgreSQL returns them.

### Append-only, in the database

- The migration revokes `UPDATE`, `DELETE` and `TRUNCATE` on `audit_records` from the app role. The role is named from `current_user` (`<service>_migrator` to `<service>_app`), so a renamed copy keeps working. Provisioning re-applies default privileges only, never grants on existing tables (ADR 0005).
- Triggers refuse `UPDATE`, `DELETE` and `TRUNCATE` to every role that runs them, the owner included. A second migration adds a trigger that sets `recorded_at` on every insert: the writer cannot choose its own recording time. A `CHECK` keeps the time to milliseconds.
- The guarantee holds against the app role and against mistakes, not against the owner. Any later migration (or the migrator role) could grant privileges back, or drop or disable a trigger, as a superuser could. So the service checks at start-up and in its readiness (`appendOnly`, `src/infrastructure/append-only.ts`):
  - the app role holds none of `UPDATE`, `DELETE`, `TRUNCATE`, `REFERENCES` or `TRIGGER` on the table, nor `UPDATE` or `REFERENCES` on any column;
  - all three triggers exist, are enabled, have the definition PostgreSQL prints for them (operations, timing, function), and their functions have the body the migrations gave them (an md5 without carriage returns, so CRLF checkouts match);
  - no other trigger is on the table, and the app role may not set `session_replication_role` (which would skip the triggers);
  - the millisecond `CHECK` is there and validated.

  The expected definitions and hashes are constants in that file: a migration that changes a trigger has to change them too, in the same review. The start-up check refuses to start on any error but an unreachable database (`databaseUnavailable`, now exported by `@workspace/db`).

  A migration that lifts a safeguard therefore stops the service instead of passing quietly. Integration tests see it report a disabled trigger, a privilege granted back on the table or a column, a trigger made again for fewer operations, a trigger function made harmless, a trigger it does not expect and a dropped `CHECK`.

- Integration tests check each safeguard on its own: one checks the privilege error, the other the trigger's message. Each test was seen failing with its safeguard removed. The exception is `TRUNCATE`, which default privileges never grant: revoking it is belt and braces, and the start-up check covers it.
- Integration tests therefore cannot empty the table; each uses tenants of its own.
- Recommended over application checks alone: an adapter bug or a stray script cannot rewrite history, and the checks make an undone safeguard visible. Detecting changes by the owner itself (a hash chain, digests exported to storage the service cannot write) is deferred, below.

### Control-plane data

- One database for every tenant, pool or silo, like entitlement (ADR 0019): no placement migration, no placement consumer, no silo pools.
- Recommended for Phase 1: the events come from the control-plane services, and a silo tenant's audit trail living in its silo is a product decision for later.
- Tenant isolation is unchanged: `tenant_id` leads the key and the index, row-level security is `ENABLE`d and `FORCE`d with the tenant policy, and every query runs in `withTenantTransaction`. A record is written in the consumer's tenant transaction, together with its inbox row.

### Read API with a cursor

- `GET /tenants/{tenantId}/audit-records?limit=&cursor=` needs `audit.records.read`. It returns newest first, by `recorded_at` then `event_id`, with an index of the same order (since docs/adr/0063: by `occurred_at` then `event_id`).
- `recorded_at` is the statement's time truncated to milliseconds, the precision of JavaScript dates, set by the database on every insert. A cursor made from a record therefore matches the database value exactly. A cursor with more digits is refused.
- The keyset query is an index condition on the read index; an integration test checks the plan.
- The cursor is base64url JSON of `(recordedAt, id)` (since docs/adr/0063: `(occurredAt, id)`), opaque to clients and checked with Zod: a cursor this service did not make is a 400. Recommended over a global sequence number, which would leak the activity of other tenants through its gaps.
- `limit` is 1 to 100 (default 50). The service reads one more record than asked, to tell whether there is a next page without counting.
- There is no operation that writes, changes or removes a record.

### Web app

- The tenant page shows the ten latest records in an Activity panel, rendered on the server, through the new required `AUDIT_URL`.
- Labels come from messages per type (`tenant.activity.events.<service>-<entity>-<fact>`); a type without a label shows its own name. The most telling payload field is shown next to the label, read defensively.
- A 403 hides the panel, and any other failure says the activity could not be loaded (`panelState`, shared with the plan panel).
- The panel shows when each event happened (`occurredAt`), in the order the records were recorded. With consumer lag the times shown can be slightly out of order (since docs/adr/0063: in the order the events happened).
- Times are shown in UTC and labelled so: the server does not know the browser's time zone, so next-intl's `timeZone` is now `UTC` for the whole app. This extends the i18n setup of ADR 0016.

## Consequences

- Every foundation event is recorded once per tenant, and nothing in the app can change a record. The end-to-end test deletes a role through the web app and waits for its `access.role.changed.v1` record in the Activity panel (since docs/adr/0036: it creates and deletes one, and waits for two `access.role.changed.v2` records).
- `pnpm web:dev|web:e2e` start the audit service too (port `portBase+404`).

Known limitations, recorded and deferred:

- **No actor.** Events say what happened, not who did it. The correlation id links a record to the request's logs and trace (ADR 0017), which name the user only as long as logs are kept. An `actor` needs a new envelope field set from the request context, and every service's outbox and consumer to carry it. The strict envelope makes that a coordinated contract change.
- **Facts are as coarse as the events.** The events were designed for cache invalidation and sagas. Creating a role publishes nothing, and `access.assignments.changed.v1` names the subject but not the role. Richer audit facts are new event versions of their owning services.
- **No retention or erasure.** Records are kept forever. Subjects are Keycloak ids (pseudonymous), but erasure requests will need a design, such as redacting subjects by a reviewed migration. Retention or purge will be a migration that says so, together with a decision on partitioning by time.
- **Order is by recording time** (since docs/adr/0063: by the event's own time, with the limits named there). Events handled at the same time (the consumer takes several) can commit out of their `recorded_at` order. A record that commits after a reader has paged past its position shows up only on a fresh first page. That is acceptable for a human-read trail; an export would read by time window instead.
- **A dead-lettered event is a lasting gap.** An event whose payload does not match its contract goes to `audit.events.dlq`. ADR 0012 makes replays from a dead-letter queue untrusted on purpose (their publisher is empty), so there is no sanctioned way to record it later. The "Dead letters waiting" alert is the signal. A reviewed path that adds such a record afterwards, run by an operator, is deferred.
- **A compromised service can take another event's id.** Every service may read the `events` exchange. One that is compromised could publish its own, valid event with the id of another service's event in the same tenant. If it arrives first, the inbox (keyed by consumer and message id, ADR 0012) skips the genuine event as a duplicate. The fix belongs in `@workspace/messaging`, for every consumer: key the inbox on the event type too, or refuse a duplicate whose type differs. It is deferred to a messaging change of its own. **Done** in docs/adr/0065: the inbox keeps them apart, and the audit service dead-letters an event whose id is taken in its records instead of skipping it. That event is still missing from the records, but no longer without an alert.
- **The owner can still change history.** See above: the checks make a lifted safeguard visible, but a migration that changes records and restores the safeguards afterwards would go unnoticed. A hash chain per tenant, or digests kept outside the service, is deferred.
- **Correlation ids come from requests.** A caller may send its own request id (`x-request-id`, checked against `CORRELATION_ID`), so the correlation id of a record is a lookup aid, not evidence.
- **Events before the service ran are not there.** The audit service hears only what is published once its queue exists. Locally, tenants made before Stage 13 have a partial history.
