# 0067. Membership counts in every decision, and a change runs in one transaction with its check

- Status: Accepted
- Date: 2027-01-02
- Amends: [0013](0013-access-and-authorization.md) (an assignment needs a membership; the check and the write are one transaction), [0023](0023-role-editing-and-the-permission-choice.md) (the same for editing a role), [0057](0057-one-owner-and-what-every-member-may-read.md) (the membership also decides about assigned roles)

## Context

Two gaps in the access service were accepted while nothing was deployed.

- **A role without a membership.** An assignment allowed what its role says, also for someone who was never a member or is no longer one. Since 0057 the service knows who is a member, but used it only for what every member may read.
- **A check apart from its write.** The caller's rights were read in one transaction and the change was written in the next. Someone whose role was taken away in between still made the change. A role that gained permissions in between could be given by someone who does not hold them.

## Decision

**No membership, no permission.** Without a current membership the caller has no grants at all, whatever is assigned to them (`resolveGrants`). Every decision goes through that function: the decisions of other services, `/permissions`, the access service's own operations, and whether an inviter may still give a role.

An assignment can still be stored for someone who is no member. It grants nothing until they are one, and counts from the moment they join, without asking again whether its giver still may give it. Refusing it would fail for a person who has just joined, until their event arrives.

**One lock per tenant for everything that changes who may do what.** The five changes of the API (create, edit and delete a role, give and take one) run entirely in `AccessStore.exclusively`: one transaction that first takes the tenant's lock, then checks, then writes. The membership events take the same lock. So whatever a check reads stays true until its write is committed.

- It is an advisory lock of the transaction, as the notification service uses one. Access has no row per tenant to lock. It is taken before any role, assignment or membership is read or locked, so two holders cannot block each other.
- The caller's permission is also checked once before the lock, so nobody without it waits in the tenant's queue or uses up the service's database connections there. Only the check under the lock counts.
- Waiting for the lock ends after 5 seconds. The API then answers 500 and has changed nothing; an event is tried again, five times in all. A holder that hangs is ended after 10 seconds, before the attempts run out.
- Reserving a member's removal ([0031](0031-reserve-member-removals-to-keep-the-last-owner.md)) takes no tenant lock: it changes nobody's rights, and the subject's row keeps it apart from a new role.
- The older guards stay (compare-and-set for roles, the locked owner rows, the reserved removal). They cost little, and they hold against an instance of the version before.

Rejected:

- Locking only the caller's rows: editing a role needs locks on the caller's roles and on the edited one, often the same row, so two managers could block each other for good.
- A version number per subject, compared at the write: it needs a column that every path keeps up to date, and the same again for the role that is given.
- `SERIALIZABLE` transactions: every caller would need to retry.

## Consequences

- Changes of roles and members of one tenant happen one after another. They are rare and take milliseconds. Decisions and lists take no lock. Someone who may manage roles can still send many changes at once; each waits with a database connection of the service. Limiting that is the task of the rate limits, which the foundation does not have yet.
- **Other services** ask access first and write in their own database. A right taken away in between, or still in their cache, can allow one more change: until the event arrives (seconds), 30 seconds at most ([0013](0013-access-and-authorization.md)). That cannot be closed without a transaction across services. Where it matters the service checks its own data too, as tenancy does for the list of members.
- **Upgrading from before 0057.** Access learns who is a member from tenancy's migration. Between replacing access and migrating tenancy, nobody has any permission, owners included. Do the two right after each other. Copies that have 0057 need nothing, provided no membership event is in access's dead letters. Going back to a version before 0057 and forward again takes every right from the members changed meanwhile, until tenancy confirms them again.
- A `tenancy.member.added.v1` or `tenancy.member.confirmed.v1` in the dead letters now means that the person can do nothing. A `tenancy.member.removed.v1` there still leaves a removed person's rights in place until it is replayed.
- While instances of the version before run, they check without the lock, so the gap is closed once all are replaced.
- Tests: the races in `services/access/test/access.test.ts` (each change) and `test-integration/postgres-access-store.test.ts` (a role taken, narrowed or widened, a member removed, against PostgreSQL).
