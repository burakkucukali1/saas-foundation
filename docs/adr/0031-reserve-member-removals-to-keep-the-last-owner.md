# 0031. Reserve a member's removal in access, so a tenant always keeps an owner

- Status: Accepted
- Date: 2026-12-28
- Amends: docs/adr/0024 (removing a member; the accepted race)

## Context

A tenant must always keep at least one tenant-wide owner. docs/adr/0024 recorded a race that broke
this, and accepted it.

Every path that removes or demotes an owner:

1. **Taking an owner assignment away** (`DELETE /v1/tenants/{id}/assignments/{id}`). The BFF uses it
   to remove a member's roles, to change a member's role (the new role first, then the others go),
   and for an owner who steps down (the caller's own assignment). Access's `removeAssignment`
   locks the tenant's tenant-wide owner rows (`SELECT … FOR UPDATE`) before it counts them, so of
   two removals at once the second waits, sees the first's result and is refused as the last
   owner. This was already safe, and a database test proved it.
2. **Deleting or editing a tenant role** (Stage 16, docs/adr/0023). Owner is a system role, stored
   in `system_role`; a tenant role's deletion cascades only to assignments of that role, and an
   edit changes only its name and permissions. Neither touches an owner.
3. **`tenancy.member.removed.v1`.** Access's handler removes every assignment of the subject,
   without the last-owner rule (the event is a fact; it cannot be refused). Tenancy sends it after
   it deletes the membership, and it deleted the membership once access said the subject held no
   role. Between that check and the deletion a role could be given; the event then took it away.
   If that role was owner and the other owners had stepped down meanwhile (allowed, because the
   new owner counted), the tenant was left without an owner. This is the race.
4. **A failed provisioning's compensation** sends `member.removed` for the would-be owner. The
   tenant never became active; dropping its owner is intended.

The check (access) and the deletion (tenancy) live in two services with two databases, so no single
transaction or lock can cover both. Cross-service locking is ruled out.

## Decision

**The removal is reserved in access, under the subject's row lock, before tenancy deletes the
membership.**

- Access's `membership_versions` row of a subject gets a `removing` flag. Its version may now be
  0: a row made before any membership event.
- New operation `POST /v1/tenants/{tenantId}/removals` `{ subject, version }`, needing
  `access.assignments.manage`. In one transaction it upserts the subject's row with `removing =
true` and `version`, unless a change with that version or a later one was applied (409), and
  then checks that the subject holds no assignment. If it holds one, it rolls back and answers 409.
- `addAssignment` first upserts the same row (`… ON CONFLICT DO UPDATE … RETURNING removing`),
  which takes its lock, and refuses (409) while `removing` is set. The reservation and an
  assignment therefore serialize on one row lock. If the assignment comes first, the reservation
  sees it and is refused. If the reservation comes first, the assignment sees the flag and is
  refused. With no row yet, both race to insert it, and the unique key makes one wait for the other.
- Tenancy's removal:
  1. checks the membership exists (404 otherwise);
  2. takes the next membership version from its sequence;
  3. reserves the removal in access at that version;
  4. deletes the membership and writes `member.removed` with that same version.
- The removal event ends the reservation. The writer applies a removal at a newer version, or at
  the same version while `removing` is set, and clears the flag. A later `member.added` clears it
  too. An older, late `member.added` is stale and leaves the reservation in place, so it cannot
  reopen the window. By the time the event arrives the subject holds nothing, and nothing was
  given since, so the event takes no owner away.
- The invariant spans two services. It holds without a cross-service lock, because the only write
  that could break it, giving a role during a removal, is refused in access, under access's own
  lock, until the removal is complete.

Recommended over:

- **Access refusing roles to non-members.** It knows memberships only from events, which lag
  behind, so the same window stays open.
- **A removal event that keeps the last owner.** That would leave a tenant whose only owner is not
  a member, so the BFF's membership check would lock everyone out.
- **A saga with compensation.** That is more moving parts for a request the user waits on.

## Consequences

- The race in docs/adr/0024 is closed. A tenant keeps an owner under any interleaving of the
  paths listed in the Context section, except a failed provisioning's compensation (path 4).
- Removing a member needs `access.assignments.manage`, not only `access.assignments.read`. The
  owner role holds it.
  - The BFF's removal takes the roles away first, which needs it anyway.
  - The BFF's rollback of a member it could not give a role also removes the membership. If the
    caller could not give the role for lack of `access.assignments.manage`, that rollback is now
    refused too, and the BFF reports the member left behind.
- While a removal is reserved, no role is given to the subject (409). The reservation lasts until
  the removal event is handled, normally well under a second.
  - If tenancy fails between the reservation and the deletion, the member stays, without roles,
    and can be given none until it is removed again. Removing it again reserves at a newer
    version and completes.
  - Adding the same user back before the removal event is handled gives a member to whom no role
    can be given until then. The BFF then takes the membership back and reports the refusal, and
    trying again a moment later works.
- An assignment given to a subject before any membership event creates its row at version 0.
  Every event supersedes it.
- Verified by:
  - integration tests in `services/access/test-integration/postgres-access-store.test.ts`
    against real PostgreSQL. A role given while a removal is being reserved: exactly one of the
    two succeeds, both with the subject's row present and before any membership event, with
    the two truly overlapping (a third transaction holds the lock until both wait). The ADR 0024
    race: the role given during a removal is refused, of two owners stepping down at once only
    one succeeds, and after the removal event an owner remains. Also: the event ends the
    reservation, a late older `member.added` does not, refusal while roles are held, a stale
    version, tenant isolation. The existing test of two owners removing each other at once covers
    path 1. The tests fail when `addAssignment` ignores the reservation (checked);
  - unit tests in `services/access/test` (the use case, the HTTP operation, the writer told which
    change it applies) and `services/tenancy/test` (the order of the steps, the request to access,
    409/403/503);
  - `services/tenancy/test-integration/postgres-member-store.test.ts`: the removal event
    carries the reserved version.
