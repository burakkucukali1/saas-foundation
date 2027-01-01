# 0024. Add and remove tenant members through the tenancy service, with roles given through access

- Status: Accepted
- Date: 2026-12-27
- Amended by: docs/adr/0031 (removals reserved in access; the last-owner race closed), docs/adr/0034 (the reservation uses tenancy's own token; removing needs only `tenancy.members.manage`), docs/adr/0035 (members are invited by email; `POST /tenants/{id}/members`, naming a member by user ID and the BFF's compensation are gone; the limit counts open invitations), docs/adr/0052 (the members API adds names and verified addresses, read live from Keycloak), docs/adr/0057 (one owner, whom nobody can appoint; every member reads members and roles without a role; invitations need `tenancy.members.manage`; the event `tenancy.member.confirmed.v1`), [0058](0058-pages-for-members-roles-and-activity-and-one-gate.md) (members have a page; controls are shown by permission), [0061](0061-an-activity-page-that-says-who-did-what.md) (the removal event says who removed)

## Context

Until this stage only provisioning added a member, and only the owner (docs/adr/0015). The access
service already handled `tenancy.member.added.v1` and `tenancy.member.removed.v1` for any subject,
and the entitlement service counted members in its `members` gauge. Nothing added a second member,
and nothing enforced the plan's member limit (docs/adr/0019 deferred it "until members can be
invited").

The task: let a tenant's owner (or anyone the roles allow) add an existing user as a member who is
not the owner, give them a role, change it and remove them, from the web app. A member limit that
exists must be respected; no new limit is invented.

Questions:

- Which service owns the operation, and how is it guarded?
- How is the user named? There is no user directory: Keycloak is the only one, and no service has
  admin access to it.
- How do a membership (tenancy) and a role (access) stay consistent when they live in two services?
- How is the limit asked, and how is a race at the last free place avoided?
- Removing a member makes access drop all their assignments, the last owner's too. How does the
  last-owner rule survive?

## Decision

- **Tenancy owns the members API.** `GET`, `POST /tenants/{id}/members` and
  `DELETE /tenants/{id}/members/{subject}`. They are guarded like the generated services'
  operations (`authorizeOperations` of `@workspace/authz`, deny by default, docs/adr/0013) by two
  new permissions of the catalog: `tenancy.members.read` and `tenancy.members.manage`. The `owner`
  system role holds them, as it holds every permission. The tenant operations of earlier stages
  stay as they were.
- **A member is named by their user ID** (the token's `sub`). The account page shows it to the
  user, who passes it on. Inviting by email is deferred: it needs a user directory or an invite
  flow. **Replaced in Stage 30** (docs/adr/0035): members are invited by email and join by
  accepting the link, without a role, which a member then gives. Tenancy cannot check that a subject is a real user; it accepts any subject that
  `subjectSchema` allows, except `.` and `..`: a URL drops such a path segment, so that member
  could never be removed again. A wrong one holds nothing a person can use and can be removed.
- **A member is added without a role, and the role is given through access.** The membership event
  carries no `systemRole`. The backend-for-frontend then gives the chosen role (system or tenant
  role) with `POST /v1/tenants/{id}/assignments`, so access's rules apply unchanged: no escalation,
  and only roles of the tenant. If the role cannot be given, the BFF removes the membership again
  (compensation) and passes the refusal on. A failed compensation is logged; the member then has
  no role and can be removed. Recommended over a role in the membership event: tenancy would have
  to decide escalation for tenant roles, which is access's rule.
- **The limit is asked of entitlement.** Before it adds, tenancy asks
  `GET /tenants/{id}/entitlements` with the caller's token and reads the `members` meter's limit
  (`null`, or a plan without that meter, means none: no limit is invented). It counts its own memberships under the tenant row's `FOR UPDATE` lock, so
  two adds at the last free place cannot both pass. At the limit the answer is 409. When
  entitlement does not answer, the add is refused with 503 (the reason is logged, never the
  cause, which can hold URLs): the limit is not skipped. Because the
  caller's token is used, adding needs `entitlement.entitlements.read` too; an owner has it.
  Recommended over a copy of the plan in tenancy (a second read model to keep in step) and over
  the gauge (it counts events and lags behind).
- **A member with roles is not removed.** Tenancy asks access, with the caller's token, to reserve
  the removal (`POST /v1/tenants/{id}/removals`, docs/adr/0031; until then it asked
  `GET /v1/tenants/{id}/assignments?subject=…&limit=1`) and answers 409 while any remain. The BFF first takes every assignment of the member away through access, where the
  last-owner and escalation rules hold, the owner role last, and removes the membership only after
  that. So the last owner cannot be removed, and `member.removed`, which drops assignments without
  those rules, finds none: the reservation keeps any role from being given meanwhile
  (docs/adr/0031). Removing needs `access.assignments.manage` too (was `access.assignments.read`).
  Since docs/adr/0034 tenancy reserves with its own service token, not the caller's, and access
  checks no permission for it.
- **Changing a role** is two calls to access from the BFF: give the new tenant-wide role first,
  then take the member's other tenant-wide assignments away. A refusal stops it; the member then
  holds the new role and possibly the old one, never none. Resource-scoped assignments stay. The
  BFF first checks that the subject is a member (404 otherwise): the route gives roles to members
  only.
- The tenancy service runs an outbox relay too (as the provisioning CLI does; several relays are
  safe, docs/adr/0012), and a decision
  cache with invalidation, so it needs `RABBITMQ_URL`, `ACCESS_URL` and `ENTITLEMENT_URL`.
- The web app's tenant page gets a members panel (list, add, change role, remove) through new BFF
  routes `/api/tenants/{slug}/members` and `/api/tenants/{slug}/members/{subject}`, with the origin,
  content-type and size checks of the roles routes. Users without `tenancy.members.read` and
  `access.assignments.read` do not see it.

## Consequences

- A tenant can have members who are not owners, each with a role of their own, and the plan's
  member limit is enforced at the moment a member is added.
- Membership and roles are kept consistent by the BFF's order of calls, not by a saga. Recommended
  because every step is a single request the user waits for and sees the result of; a saga would
  be needed for a workflow that must finish without a user, which this is not.
- Access does not check assignments against memberships (unchanged, docs/adr/0013), and the
  services' `authorizeOperations` asks access only. So the membership check of a request is the
  BFF's (`tenantBySlug`), and an assignment of a non-member would be honoured by a service called
  directly with that subject's token. The BFF's routes give roles to members only, and removing a
  member takes their roles first. Checking memberships in access decisions is deferred: it needs
  access to keep the memberships it already receives as a read model.
- **The last-owner race is closed** (docs/adr/0031). Until then, a role given between the
  removal's check (access) and the membership's deletion (tenancy) was dropped by `member.removed`
  without access's rules, and with an owner role and the other owners stepping down meanwhile the
  tenant was left without one. Access now reserves the removal under the subject's row lock and
  refuses roles to the subject until the removal event, so the event takes nothing away.
- A member added back before access handles its removal event can be given no role until then
  (docs/adr/0031): the BFF takes the membership back and reports it, and trying again works. A
  late `member.removed` therefore takes no role given after the re-add.
- Removing a member is not atomic: a refusal partway through (the last owner, 409; escalation, 403)
  leaves the member with the roles not yet taken. The owner role goes last, so a refused last owner
  keeps all their roles. A tenancy failure after the roles are gone leaves a member without a role,
  who can be removed again.
- The members panel reads at most 500 assignments (the access service's page). Past that, it may
  show a member without a role. Following `hasMore` is deferred until a tenant gets near that
  size. A removal does not page: access checks for any assignment under the reservation's lock.
- A plan downgrade below the current number of members removes nobody; only new adds are refused.
- Verified by:
  - unit tests in `services/tenancy/test`: the use cases (limit, exists, inactive, roles held),
    the checks against entitlement and access (403, other errors, malformed answers, no answer), and the
    routes over HTTP (permissions, 400, 401, 403, 409, 503);
  - integration tests against PostgreSQL (`postgres-member-store.test.ts`): events with versions,
    the limit, two concurrent adds at the last free place, a deterministic test that an add waits
    for the tenant lock (fails without `FOR UPDATE`), an inactive or unknown tenant; the image
    test starts the service with its new environment;
  - `apps/web/test/members-data.test.ts` (the order of calls and the compensation),
    `member-form.test.ts` and `members-panel.test.tsx`;
  - Playwright in `apps/web/e2e/members.spec.ts`: alice adds bob to North with a role of North's
    own; bob sees what it allows and is refused the rest; an edit of the role reaches the
    entitlement service's decision cache within seconds; the members gauge follows the add and
    the removal (the service's relay publishes); a role change; the last owner kept; bob removed.
    Bob, allowed to manage members, cannot add an owner (the membership is taken back), promote
    himself, remove alice or give a role to a non-member. North's free plan refuses a fourth
    member. The routes refuse other origins and malformed requests.
