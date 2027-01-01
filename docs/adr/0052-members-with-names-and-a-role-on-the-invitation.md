# 0052. Members shown by name, and a role on the invitation

- Status: Accepted
- Date: 2026-12-30
- Amends: [0036](0036-role-changes-before-and-after.md) (when a strict version 1 may get an optional field), [0015](0015-tenant-provisioning-saga-and-silo-placement.md) and [0024](0024-tenant-members-through-tenancy.md) (what `tenancy.member.added.v1` may carry; the members API has names), [0034](0034-service-identities-with-client-credentials.md) (a fourth service client, `directory-service`), [0035](0035-invite-members-by-email.md) (an invitation may name a role; the member joins with it), [0041](0041-shadcn-components-from-the-theme-file.md) (shadcn/ui's `Dialog`), [0050](0050-settings-area-and-the-account-in-keycloak.md) (a second user of Keycloak's Admin API)
- Amended by: docs/adr/0057 (one owner, whom nobody can appoint; every member reads members and roles without a role; invitations need `tenancy.members.manage`; the event `tenancy.member.confirmed.v1`), [0058](0058-pages-for-members-roles-and-activity-and-one-gate.md) (the two cards are on the members page), [0059](0059-icon-buttons-with-tooltips-in-the-members-table.md) (icon buttons, a dialog for the role, nothing on the owner's row)

## Context

The members list showed user IDs, because the platform keeps no names (ADR 0024). An invited member joined without a role and could do nothing until somebody gave them one. The task asks for a card with avatars, names, addresses, the join date and role badges, and for an invitation dialog with a role.

Questions:

- Where do names and addresses come from, without a second copy of personal data?
- Who decides whether the inviter may give the role, and when?

## Decision

**A role on the invitation**

- An invitation may name one role: a system role or one of the tenant's own. Tenancy stores it with the invitation. Without one the member joins without a role, as before.
- **Checked twice, by access both times.** Tenancy never judges roles.
  - At the invitation, tenancy asks `POST /v1/tenants/{id}/assignment-checks` with the inviter's own token. The rule is the one for giving a role: `access.assignments.manage`, and every permission of the role.
  - At the acceptance, `tenancy.member.added.v1` carries `grant: { role, grantedBy }`. It is a wish, not a decision: access checks the inviter's rights again, as they are then, just before it gives the role, and holds the role still meanwhile. If the role is gone, or the inviter may no longer give it, the member joins without a role.
- `grant` is an optional field, and the event stays version 1. ADR 0036 made a version 2 because a strict version 1 refuses new fields. The rule from here on: an optional field may join a strict version 1 only when every consumer is one of ours and is deployed before the producer; otherwise, publish a new version.

**Names and addresses**

- **Read live from Keycloak**, never stored in our databases. Tenancy adds them to `GET /tenants/{id}/members`, behind `tenancy.members.read`. An address is shown only if it is verified.
- **A client of its own, `directory-service`**, with `view-users` and nothing else. `tenancy-service` has no right in Keycloak, and keeps none.
- **Best effort.** The list waits two seconds at most and looks up at most 200 members; answers are kept in memory for a minute. After a failure nobody waits again for ten seconds. Without an answer, or without the setting `DIRECTORY_CLIENT_SECRET`, the page shows the user ID.
- **The operator's list has no names**: operators need IDs only (ADR 0038).

**The page**

- Two cards on the tenant's page, "Team members" and "Invitations". The sidebar's Members leads to the first.
- Inviting is a dialog (shadcn/ui's `Dialog`). It keeps what was typed until the invitation is sent.
- Removing a member asks for confirmation.

Rejected:

- Copying names into tenancy at the acceptance: they go stale, and are one more place to erase.
- Reading names with the user's own token: Keycloak would have to let every member read users.
- Giving `view-users` to `tenancy-service`: the token that other services trust would then also read every user.
- Deciding the role only at the invitation: a link lives seven days, and the inviter may lose their rights in that time.

## Consequences

- **Order of deployment:** access, entitlement, audit and notification first, then tenancy, then the web app. An older consumer refuses an event with a `grant`, and it ends in the dead letters. Rolling back goes the other way round: tenancy before any consumer.
- An invitation accepted by an older tenancy, during a rollout or after a rollback, gives no role.
- Other environments need the client `directory-service` as in the realm file. Local realms get it from `pnpm env:init` and `pnpm infra:up`.
- `view-users` reaches every user of the realm; Keycloak has no smaller right for reading by ID. Only tenancy holds the secret, and it asks only for members of the tenant the caller may see.
- A changed name can take a minute to show.
- In a tenant with more than 200 members, the first list shows some by ID; the next request, within a minute, fills in the following 200.
- A member whose role was refused at the acceptance has no role and no message says why. The card shows "no role", and a manager can give one. In the audit trail, the `grant` of `tenancy.member.added.v1` is what was asked; only `access.assignments.changed.v1` says that a role was given.
- Someone who is a member already and accepts an invitation with a role keeps the roles they have; the invitation is used up.
- `tenancy.members.read` now shows names and addresses too, also to the holders of existing roles.
- No service may be called `directory`: the client name is taken.
- Verified by:
  - `services/access`: `memberships.test.ts`, `access.test.ts`, `http.test.ts`, `test-integration/membership-consumer.test.ts`;
  - `services/tenancy`: `member-directory.test.ts`, the invitation tests, and `test-integration`;
  - `infra:test` (the client and its one right in an existing realm);
  - `apps/web`: `members-panel.test.tsx`, `e2e/members.spec.ts` (light and dark, keyboard, axe, 320 pixels).
