# 0063. Read audit records in the order the events happened

- Status: Accepted
- Date: 2027-01-02
- Amends: [0020](0020-audit-records.md) (the order of the records, the cursor and the index)

## Context

The audit service read a tenant's records by the time it recorded them ([0020](0020-audit-records.md)). It handles several events at once, so two that happen shortly after each other are recorded in either order, often in the same millisecond. The activity page then showed "deleted the role" below "created the role". A browser test found it: run 53198472530 on `main`.

## Decision

**Newest first by `occurred_at`, the event's own time, then by `event_id`.** The query, the cursor, `isOlder` and the index use the same two keys. The records are listed in one place, the read API; the activity page shows its order unchanged, and no command line reads them.

- The order depends only on the events, never on which one was handled first.
- `event_id` is random, so for two events of the same millisecond the order is always the same, but says nothing about which came first. Two actions of a person are further apart than that.
- The cursor carries `occurredAt` to the millisecond. A `CHECK` keeps the stored times to the same precision, and the service does not start without it. A cursor made before is refused (400) rather than read as another time.
- A migration adds the index `(tenant_id, occurred_at DESC, event_id DESC)` and drops the one by recording time, which nothing uses any more.
- `recorded_at` stays as it was: set by the database, never by a writer, and part of every answer.

Rejected:

- Sorting in the web app: only within the records it fetched, and the API would keep the other order.
- Handling one event at a time: slower, and events of different services could still arrive in another order.
- A sequence number per tenant in every event: an exact order also within a millisecond, for a change of the envelope and of every service.

## Consequences

- The time is the publisher's. Services, or instances of one, with clocks that differ can appear in the wrong order by that difference, and a compromised service could date its event back so that it appears further down. `recordedAt` in the API still tells when the record was made.
- Nor is there an upper limit: a compromised service, or one whose clock is far ahead, could date events into the future. They stay on top until then, and enough of them push the real ones off the activity page, which shows the newest 50. A time beyond the year 9999 would even make the page fail, since the web app refuses it. Accepted for now: only the foundation's own services can publish, and the API still returns every record. Refusing such an event would lose an audit fact, so a limit needs a decision of its own.
- An event that arrives late takes its place among the older ones. Someone already reading further pages sees it only after starting again.
- Upgrade: migrate audit, then replace its instances. Until then an old instance sorts without an index. The migration keeps writers out while it builds the index, and readers too while it checks the times. With a very large table (minutes of building), stop the audit instances first: then the events wait in the queue, while a running instance would try each a few times and dead-letter it. Should a record have a finer time, which only a hand-made insert could cause, the migration fails and changes nothing.
- Tests: `services/audit/test-integration/postgres-audit-records.test.ts` (two events a millisecond apart and in the same one, recorded in both orders; pages; the index), `test/audit.test.ts`, `domain.test.ts` and `http.test.ts`, and `apps/web/e2e/activity.spec.ts`.
