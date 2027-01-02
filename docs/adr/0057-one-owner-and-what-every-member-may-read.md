# 0057. One owner, and what every member may read

- Status: Accepted
- Date: 2027-01-01
- Amends: [0013](0013-access-and-authorization.md) (members read without a role; the owner role is given by nobody), [0015](0015-tenant-provisioning-saga-and-silo-placement.md) (a third membership event), [0024](0024-tenant-members-through-tenancy.md) (who sees the members), [0031](0031-reserve-member-removals-to-keep-the-last-owner.md) (access keeps memberships), [0035](0035-invite-members-by-email.md) (who sees the invitations; sending one again), [0052](0052-members-with-names-and-a-role-on-the-invitation.md) (an invitation never offers the owner role)
- Amended by: [0059](0059-icon-buttons-with-tooltips-in-the-members-table.md) (icon buttons, a dialog for the role, nothing on the owner's row), [0060](0060-role-names-and-permission-labels-in-every-language.md) (the names of the system roles are kept free in every language), [0067](0067-membership-in-every-decision-and-checks-with-their-write.md) (no permission without a membership; a change and its check are one transaction)

## Context

An audit of the endpoints for roles, members and invitations found these gaps:

- A member without a role could read neither the members nor the roles of their own workspace.
- The open invitations, with their addresses, were readable with `tenancy.members.read`.
- An owner could make other owners, by a role change or an invitation.
- The web app had no way to ask what its user may do. It tried a request and hid the panel on a 403.
- An invitation could be listed and withdrawn, but not sent again.

## Decision

**What each endpoint needs.** The server checks it on every request; the web app only hides.

| Endpoint                                                   | Permission                                                                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| access `GET /v1/tenants/{id}/roles`                        | `access.roles.read` (every member)                                                               |
| access `POST`, `PUT`, `DELETE …/roles`                     | `access.roles.manage`, and every permission the role has or gets                                 |
| access `GET …/assignments`                                 | `access.assignments.read` (every member)                                                         |
| access `POST`, `DELETE …/assignments`, `assignment-checks` | `access.assignments.manage`, and every permission of the role; the owner role is given by nobody |
| access `POST …/decisions`, `GET …/permissions`             | a token: answers about the caller only                                                           |
| access `POST …/removals`                                   | the tenancy service's own identity                                                               |
| tenancy `GET /tenants/{id}/members`                        | `tenancy.members.read` (every member), and being a member                                        |
| tenancy `DELETE …/members/{subject}`                       | `tenancy.members.manage`                                                                         |
| tenancy `GET`, `POST …/invitations`, `DELETE …/{id}`       | `tenancy.members.manage`                                                                         |
| tenancy `POST …/invitations/{id}/resend`                   | `tenancy.members.manage`, and the right to give the offered role                                 |
| tenancy `POST /invitations/accept`                         | the link's token and the invited, verified address                                               |

Changing a member's role is a `POST` and a `DELETE` of assignments; removing a member with roles takes their assignments first. So in the web app both need `access.assignments.manage`, and removing also `tenancy.members.manage`.

No new permission was needed.

**Every member may read.** `MEMBER_PERMISSIONS` in `@workspace/contracts` names what a member may do without a role: `access.roles.read`, `access.assignments.read`, `tenancy.members.read`. The access service adds them to the decisions for a member. It therefore keeps, per tenant and subject, whether the tenancy service says they belong to it, from the events it already hears.

- This is apart from the version that orders role changes: a removal that is only reserved (ADR 0031) has not happened, and its member still reads.
- Joining and leaving now always publish `access.assignments.changed.v1`, also without a role, so that caches forget.
- Members from before this stage are announced once by `tenancy.member.confirmed.v1`, written by a migration of the tenancy service. It changes no role and leaves nothing in the audit trail.
- The list of members, with its names and addresses, also asks tenancy's own memberships: a removed person reads it no longer, even if access has not heard of the removal yet.

**One owner.** A workspace's owner is its first user, set by provisioning. After that nobody gives the system role `owner`, the owner included: not by an assignment, a role change or an invitation (403). An invitation from before that still offers it is accepted without a role. A workspace's own role cannot take the name of a system role (409), so no other role has the owner's name. One that had it before keeps it until its next edit, which asks for another.

- The owner role can still be taken away while another owner is left, and the last owner stays (409, as before). Workspaces from before may have several owners; they keep them until someone takes the role away. That is why there is no unique index.
- **Ownership is the system role, not its permissions.** An owner may still make a role that holds every permission and give it to someone. That person can then do everything except be the owner, and the owner can take it back. Forbidding it would need a second class of permissions, which nobody asked for.

**What the user may do, in one place.** `GET /v1/tenants/{id}/permissions` answers the caller's tenant-wide permissions, and nothing for a stranger. The web app reads it in `permissionsOf` (`apps/web/src/server/tenant-data.ts`) only, and never derives it from role names.

**Sending an invitation again** makes a new one: new link, new lifetime, and the old link stops working, in one transaction. It counts towards the day's limit like any invitation. The sender becomes the inviter, because access checks the inviter's rights at the acceptance. If the email cannot be sent, the new invitation is withdrawn like any other, and the address must be invited again. An old invitation that offers the owner role cannot be sent again (403): withdraw it and invite with another role.

**The web app refuses a change of several steps before the first one.** Changing a role and removing a member are several requests. It asks `permissionsOf` for the permissions of all of them, and refuses to take the role of the only owner. Without these checks a later step was refused and the earlier ones stayed. The services still decide each step.

Rejected:

- A system role `member` given to everyone: a role to assign, to keep in step and to take away by mistake.
- Access asking tenancy for the membership on every decision: a call per decision, and a cycle between the two services.
- Extending the life of an old invitation's link: its token is stored as a hash only, so the email could not be written again.

## Consequences

- **Upgrade order:** migrate access and **replace every instance of it**; then migrate and replace tenancy; then the web app. An event that no queue is bound to is lost, and an old instance sends one it does not know to the dead letters. If that happened, members from before without a role read nothing, as before. The remedy is a new migration of tenancy with the same content: sending the confirmations again is safe.
- **The migration of tenancy is for thousands of members, not millions.** It holds the tables of memberships and events until all members are written, so tenancy answers nothing meanwhile. The confirmations also queue before everything that comes after them: make no workspace until they are through. With very many members, send them in batches ([ADR 0011](0011-data-backfills-under-row-level-security.md)).
- A removal that is under way during that migration answers "no such member" although the person stays. Remove them again.
- **For a moment after the upgrade** members without a role read nothing, as before.
- **A `tenancy.member.removed.v1` in the dead letters is a security matter now.** Until it is replayed, the removed person may still read the roles and who holds them at access itself. Names and addresses are safe (above).
- Names and verified addresses of all members are now visible to every member of the workspace. A product that does not want that removes `tenancy.members.read` from `MEMBER_PERMISSIONS`.
- A right a member has without a role cannot be taken from one member alone.
- **Going back:** the older access service ignores the new columns and does not know the new event type; its queue stays bound, and each such event then ends in the dead letters. Whatever an older access service applies meanwhile, it ends the reading rights of that member (fail closed). After a second upgrade, the members need the confirmation again, as above.
- Passing ownership to another person is not possible through the app. It needs its own decision.
- Verified by:
  - `services/access/test/http.test.ts` and `access.test.ts` (403 for each operation, the owner role, the member's rights), `memberships.test.ts`;
  - `services/access/test-integration/` (membership events, the caches, the stored membership);
  - `services/tenancy/test/http.test.ts`, `invitations.test.ts`, `test-integration/confirm-members.test.ts` and `postgres-invitation-store.test.ts`;
  - `apps/web/test/members-data.test.ts` and `members-panel.test.tsx`, `apps/web/e2e/members.spec.ts`.
