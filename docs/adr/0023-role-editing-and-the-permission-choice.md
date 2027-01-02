# 0023. Edit tenant roles as a whole, and offer every permission of the catalog

- Status: Accepted
- Date: 2026-12-27
- Amended by: docs/adr/0036 (the role event of version 2 carries the role before and after; deleting is compare-and-set too), [0058](0058-pages-for-members-roles-and-activity-and-one-gate.md) (roles have a page; a reader sees no controls), [0060](0060-role-names-and-permission-labels-in-every-language.md) (the form has the names and the permissions' labels; 190 permissions at most), [0067](0067-membership-in-every-decision-and-checks-with-their-write.md) (no permission without a membership; a change and its check are one transaction)

## Context

The roles panel of the web app could create a role with exactly one permission, chosen in a
select, and could not change a role after creating it. The access service already took a list of
permissions on create (ADR 0013: permissions in code, roles as data), but had no edit
operation.

The panel built its list of choices from the union of the system roles' permissions. That list
happened to be complete only because the owner system role holds every permission. A permission
that no system role holds could never be chosen, and nothing said so. The source of truth for all
permissions is the catalog in `packages/contracts/src/permissions.ts` (`PERMISSIONS`,
`PERMISSION_KEYS`). The web app does not import it.

Editing a role changes the decisions of everyone who holds it, so it needs the same protections as
creating, giving and deleting roles:

- `access.roles.manage`;
- no escalation (`mayHandOver`);
- an event so that cached decisions are forgotten and audit records the change.

## Decision

- **The permission choice comes from the catalog.** `GET /v1/tenants/{id}/roles` adds a field `permissions`: every key of `PERMISSION_KEYS`. The web app offers exactly these as checkboxes. It shows the keys only: the catalog's descriptions are English, and every user-facing text must exist in every locale.
- **A role is edited as a whole.** `PUT /v1/tenants/{id}/roles/{roleId}` takes the same body as a create (name and permissions, Zod-checked) and returns the role. The domain applies the create rules again (`editRole`): name pattern, 1–200 permissions, all in the catalog. Id and creation time stay.
- **No escalation, either way.** The caller needs `access.roles.manage` and must hold every permission the role has before and after the edit. So a user can neither add a permission they lack nor change a role that grants more than they hold, not even to narrow it. This is the same rule as deleting a role.
- **Compare-and-set against concurrent edits.** The store replaces the role only while its name and permissions are still those the checks were made against. If not, the answer is 409 ("changed meanwhile"), and a new name that another role of the tenant has is also 409.
- **One event per real change.** An edit that changes the name or the permission set writes `access.role.changed.v1` to the outbox in the same transaction. The services' decision caches (`@workspace/authz`) and the audit service already consume it. Audit records that the role changed, not its old or new contents: the event carries only `{ roleId }`, for edits and deletes alike (since docs/adr/0036, `access.role.changed.v2` next to it carries both, and audit records that). An edit that changes nothing writes no event.
- **System roles stay read-only.** They live in the catalog, not in the store, so there is nothing to edit. The owner role and the last-owner protection are untouched.
- The web app adds a `PUT` to its existing BFF route `/api/tenants/{slug}/roles/{roleId}`, with the same origin, content-type and size checks as the create. `packages/ui` gains a `Checkbox` (a native input coloured by the theme).

## Consequences

- Every permission defined in code can be put in a role from the web app. A new permission appears there without a change to the web app.
- The roles list answer grows by the catalog (a few dozen keys at most).
- The form does not know the user's own permissions. It offers the whole catalog and shows the service's 403 as a translated message. Hiding choices would need a second read and would still not replace the server's check.
- A role that still names a permission the catalog dropped can be edited by anyone who holds its other permissions: dropped permissions grant nothing, so `mayHandOver` does not require them. The edit form starts without them, so saving removes them and clears the role's `unknownPermissions` flag.
- The handler takes the list from `PERMISSION_KEYS` of `@workspace/contracts`, as it already does for the system roles; the use cases check against the same catalog through the `Catalog` port (`services/access/src/catalog.ts`). An HTTP test compares the field with `PERMISSION_KEYS`.
- The caller's own grants are read in one transaction and the role is replaced in the next, as for creating and deleting roles: a permission taken from the caller in between does not stop an edit already checked. Accepted, as for the other operations; a lock on the caller's assignments would be needed to close it. (Closed by [0067](0067-membership-in-every-decision-and-checks-with-their-write.md).)
- Compare-and-set compares the stored, sorted permission array. It cannot see a change from A to B and back to A, which is harmless: the checks depend only on name and permissions, and those match again.
- Verified by:
  - unit tests in `services/access/test`: escalation both ways, no event for a no-op, a stale edit, duplicate names, the create rules, cleaning a role of dropped permissions, PUT over HTTP, and `permissions` equal to `PERMISSION_KEYS`;
  - integration tests against PostgreSQL: compare-and-set, two truly overlapping edits of which only one wins, a deleted role, the outbox event, uniqueness per tenant, RLS through the app role;
  - `apps/web/test/role-form.test.ts`;
  - `pnpm ui:test` (Checkbox in the theme gallery);
  - Playwright in `apps/web/e2e/tenants.spec.ts`: create with several permissions, edit, a name clash, and PUT refused from another site, as a form, without a session and in another tenant.
