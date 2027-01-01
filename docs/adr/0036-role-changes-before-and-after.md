# 0036. Publish role changes with their before and after as a version 2 event, next to version 1

- Status: Accepted
- Date: 2026-12-28
- Amended by: docs/adr/0052 (a strict version 1 may get an optional field when all its consumers are deployed first), [0060](0060-role-names-and-permission-labels-in-every-language.md) (the event carries the role's key and its names), [0061](0061-an-activity-page-that-says-who-did-what.md) (the event says who changed the role; the assignment event has a version 2 too)

## Context

The audit trail recorded that a role changed, but not how: `access.role.changed.v1` carries only
`{ roleId }`, for edits and deletes alike (docs/adr/0023). Creating a role published nothing,
because nobody holds a new role and no decision changes (docs/adr/0013). The task: audit records
what changed on a role change, the name and the permissions before and after, with no secrets, and
audit stays append-only. The versioning rule (docs/adr/0012) says a payload changes only
compatibly; anything else is a new version, published next to the old one.

Questions:

- Is the richer payload a compatible change of version 1, or a version 2?
- Who keeps consuming version 1, and who moves to version 2?
- How does audit record each change once, while both versions are published?
- How can the "before" of a deletion be trusted, when the role is read before it is deleted?
- Is creating a role audited now?

## Decision

- **A new version, `access.role.changed.v2`, in `@workspace/contracts` (`access-v2.ts`).** Version 1
  is a strict object: a consumer of version 1 refuses unknown fields, so new fields are not
  compatible. Version 1 stays as it is. The version 2 payload is a union on `change`:
  - `created`: `{ roleId, change, after }`;
  - `updated`: `{ roleId, change, before, after }`;
  - `deleted`: `{ roleId, change, before }`.

  `before` and `after` are `{ name, permissions }`: the role's name and its permission keys,
  sorted, by the same rules as the access service's own (a test keeps them equal). Nothing else:
  not who holds the role, not who changed it. Role names and permission keys are no secrets. A role
  name is free text of a tenant's admins, though, and the append-only trail keeps every name a role
  ever had: a role name must not name a person. The API's description says so.

- **The access service publishes both versions** for an edit and a deletion, in the transaction of
  the change, through the outbox. Version 2 only for a creation: it changes no decision. An edit that
  changes nothing still publishes nothing.
- **Version 1 keeps driving the decision caches.** `@workspace/authz` binds only the version 1
  catalog (`ACCESS_EVENTS`), so it does not receive version 2 at all. Version 2 has its own catalog,
  `ACCESS_EVENTS_V2`, for that reason.
- **Audit records version 2 and acknowledges version 1 without recording it.** Each change is then
  recorded once. Audit keeps a handler for version 1, which checks the payload by its contract and
  records nothing, because the broker binding stays once declared (docs/adr/0012): an unhandled
  type would go to the dead-letter queue. Records of version 1 from before stay as they are.
- **Deleting a role is compare-and-set**, like editing (docs/adr/0023): it deletes the role only
  while its name and permissions are those the caller's checks, and the event's `before`, were made
  against. A role changed meanwhile answers 409, as an edit does.
- **The activity panel names a role change by the role**: its name, or `old → new` when it was
  renamed, for version 2 records; its id for version 1 records. The label becomes "Role created,
  changed or deleted".
- **One step here, three steps for a product that already runs.** The foundation runs nowhere yet,
  so this stage switches audit in one change. Done in one deployment against running services, it
  loses records in a window:
  - audit receives version 2 only once it has declared that binding, and the broker drops what it
    cannot route, so a version 2 event published before the new audit starts is lost;
  - its version 1 twin is then still in audit's queue, or in access's outbox, and the new audit
    acknowledges it without recording it;
  - in the other order (audit first), every role change of an older access replica is version 1
    only, and lost the same way.

  A product with running services copies the usual expand-then-contract instead:
  1. deploy audit recording both versions (version 1 still `audited(roleChangedPayload)`), which
     declares the version 2 binding;
  2. deploy access, everywhere;
  3. once access's outbox and audit's queues hold no role event of version 1 from before step 2,
     deploy audit with version 1 `superseded`. The trail of the time between steps 2 and 3 holds
     both versions of each change.

## Consequences

- The audit trail shows what a role was and became, from creation to deletion. It still does not
  show who made the change: events carry no actor yet (docs/adr/0020); that stays deferred.
- Version 1 stays published while any consumer uses it: the decision caches do. It is not
  deprecated.
- A deletion that races an edit now fails with 409 instead of deleting the edited role. The web
  app then reloads the roles and says the role changed meanwhile.
- The largest role change the rules allow (200 permission keys of the longest form, before and
  after) fits the 64 KiB payload limit, with under 1 KiB to spare; a test checks it, so the limits
  cannot grow past it unnoticed.
- A third version would follow the same path: a new catalog and file next to the old ones, the old
  one acknowledged by audit.
- Verified by:
  - contract tests (`packages/contracts`, and the access service's copies);
  - use-case tests of the events of each change, and of a deletion against an older version;
  - integration tests of the outbox rows, of a stale deletion, of a deletion and an edit at the
    same time, and of the rest of the store;
  - HTTP tests of a deletion (204, 404, and 409 when the role changed);
  - audit handler tests (version 2 recorded, version 1 acknowledged and not recorded);
  - the web app's activity tests;
  - the end-to-end test that creates and deletes a role and finds two version 2 records by its name,
    and none of version 1.
