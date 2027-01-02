# 0061. An activity page that says who did what

- Status: Accepted
- Date: 2027-01-01
- Amends: [0020](0020-audit-records.md) (three events name who acted), [0024](0024-tenant-members-through-tenancy.md) (a removal says who removed), [0036](0036-role-changes-before-and-after.md) (who changed the role; version 2 of the assignment event), [0058](0058-pages-for-members-roles-and-activity-and-one-gate.md) (what the page shows)
- Amended by: [0066](0066-who-acted-in-plan-and-billing-events.md) (plan and subscription events name who acted; an invitation its role)

## Context

The activity page listed the ten latest audit records by the kind of event, with ids and codes such as `plan.change`. It should say in the reader's language who did what and when. Three things were missing in the events ([0020](0020-audit-records.md)): who changed a role, which role someone got and from whom, and who removed a member.

## Decision

**The events say who acted**, where the service knows it from the verified token:

- `access.role.changed.v2` has an optional `changedBy`.
- `access.assignments.changed.v2` is new: `{ change: 'given' | 'taken', subject, role, resource?, changedBy }`, with the role's key and its names as read just before the change. It is written in the transaction of the change, next to version 1, which the decision caches still use. Version 1 also tells of changes that are no decision of a person, such as joining and leaving.
- `tenancy.member.removed.v1` has an optional `removedBy`.

Only the user's id is in an event, never a name or an address, as before. The audit service records both versions of the assignment event: version 1 is still the only record of some changes.

**The web app makes the sentences.** `apps/web/src/lib/activity.ts` turns a record into the key of a sentence and its values; the sentences are in `apps/web/messages` in every language. A test fails when an event the audit service records has no sentence. An event the app does not know reads "Something else happened.", never a code. Three kinds of records are left out, because another one says the same for people: version 1 of the assignment event, the membership access applied, and the accepted invitation (the member joined).

**Names come from the members' directory when the page is made**, not from the audit trail. So the trail still holds no personal data besides ids, and a changed name shows at once. Someone who left is "A former member" as the one who acted, and "a member" as the one it was done to.

**The page shows ten activities**, out of the 50 latest records it reads, newest first, each with the time that has passed and the time in UTC. The card appears at once and says that it is loading; the list follows in the same answer. Who may see it is unchanged: `audit.records.read`.

Rejected:

- An actor in the envelope of every event. It is the better end state, but changes the strict envelope of every service at once. Three payloads were enough.
- Sentences, or names of people, made by the audit service: texts in every language would live in a service, and names would be kept for good in a table nothing may change.

## Consequences

- **Upgrade order.** Payloads are strict, so consumers come first: audit, entitlement, notification and every service of a product's own that hears `tenancy.member.removed.v1`; then access; then tenancy; then the web app. In another order a removal ends in the dead letters of a service. In access that is a security matter ([0057](0057-one-owner-and-what-every-member-may-read.md)): the person removed keeps their roles there. Going back is the reverse, once the queues are empty.
- The new event is a new type: if access is replaced before audit, no queue takes it, and who gave which role is lost for good.
- Records from before name nobody: "Someone changed a role." Roles given or taken before the upgrade are in version 1 only, which names neither the role nor who did it. The page no longer shows them; the audit API still does.
- The page shows names, which their owners can change, and two members can have the same one. It is not evidence: the audit API has the ids.
- A role given with an accepted invitation has no activity of its own: the page says that the person joined. The invitation's own activity does not say who was invited, because the trail holds no address.
- More than 40 left-out records in a row could hide an older activity. Nothing in the app makes that many at once.
- A role given for one resource says "for one item only", without naming it: the web app does not know a product's resources.
- Two audit records for each role given or taken, in a table that only grows.
- Plans are named by their key (`free`), which is all the event has.
- Without JavaScript the list stays at "loading", because React puts it in place with a script. The app says that it needs JavaScript ([0046](0046-the-system-colour-scheme-without-javascript.md)).
- Tests: `services/access/test/access.test.ts` and `services/tenancy/test/members.test.ts` (who acted), `services/audit/test`, `apps/web/test/activity.test.ts`, `activity-panel.test.tsx` and `team-pages.test.tsx`, `apps/web/e2e/activity.spec.ts`, `members.spec.ts` and `operator.spec.ts`.
