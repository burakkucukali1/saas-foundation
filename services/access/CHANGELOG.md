# @workspace/access-service

## 1.0.0

### Minor Changes

- b00e012: Roles with several permissions, and role editing: `PUT /v1/tenants/{id}/roles/{roleId}` replaces a
  tenant role's name and permissions (no escalation, compare-and-set, `access.role.changed.v1`), and
  the roles list carries every permission of the catalog. The web app's roles panel offers them as
  checkboxes and edits roles inline; `@workspace/ui` adds `Checkbox`.
- 45d11bb: Closes the last-owner race (docs/adr/0031). Access reserves a member's removal
  (`POST /v1/tenants/{id}/removals`, needs `access.assignments.manage`) and refuses roles to the
  subject until the removal event; tenancy reserves before it deletes the membership.
- 5a2aab6: Services call each other with their own identity (docs/adr/0034). `@workspace/auth` gets
  `clientCredentialsTokens`, `callingService` and `requireCallingService`. Access's removal
  reservation (`POST /v1/tenants/{id}/removals`) takes only tenancy's service token. Tenancy needs
  `SERVICE_CLIENT_SECRET`. The realm gets the `tenancy-service` client, and `pnpm infra:up` applies it
  to an existing realm.
- 16955b9: Role changes are audited with what changed (docs/adr/0036). The access service publishes
  `access.role.changed.v2` next to `.v1`: `{ roleId, change, before?, after? }`, with the role's name
  and permissions before and after, also when a role is created. Version 1 is unchanged and still
  drives the decision caches. Audit records version 2 and acknowledges version 1 without recording
  it, so each change is recorded once. Deleting a role is compare-and-set: 409 when it changed
  meanwhile. The activity panel names role changes by the role.
- ffa7fee: The results of actions are shown as toasts (Sonner through shadcn/ui, docs/adr/0049): success,
  warning and error, in every language, light and dark, closed by themselves, by a button or by the
  keyboard. One helper maps a failed request to a localized reason. A problem may carry a `code` that
  tells it from others with the same status; the tenancy service sends `already-invited`,
  `daily-limit`, `plan-limit`, `slug-taken` and `has-tenant`, the access service `last-owner` and
  `name-taken`. The theme file gains the colours `success` and `warning`: a copy
  adds both to `color` and `colorDark`.
- 229139e: Members with names, addresses, join date and role badges, and invitations with a role from a dialog
  (docs/adr/0052). `tenancy.member.added.v1` has a new optional field, `grant`, which older consumers
  refuse: update access, entitlement, audit and notification first, then tenancy, then the web app. The
  tenancy service has a new optional setting, `DIRECTORY_CLIENT_SECRET`: the secret of the new Keycloak
  client `directory-service`, which may only view users. Without it members are listed by ID. The permission
  `tenancy.members.read` now shows names and email addresses too, also through existing roles. Local
  realms get the client from `pnpm env:init` and `pnpm infra:up`.

### Patch Changes

- cbad17b: The error pages retry with Next.js's `retry`, which fetches the page again, instead of `reset`
  (docs/adr/0047). The service images are built on `node:26.15.1-alpine` and bring their Alpine
  packages up to date (`apk upgrade` in the final `runtime` stage, which `pnpm images:scan` builds
  without the cache and `pnpm check:workflows` requires), which fixes busybox's CVE-2026-124747. `pnpm ui:test` checks
  an open menu with both themes, and every frame's error boundary has a test.
- Updated dependencies [dcf890f]
- Updated dependencies [283f718]
- Updated dependencies [6662365]
- Updated dependencies [57d5eda]
- Updated dependencies [a33692f]
- Updated dependencies [bb22798]
- Updated dependencies [797a66d]
- Updated dependencies [5a2aab6]
- Updated dependencies [4e6b083]
- Updated dependencies [16955b9]
- Updated dependencies [0e110a1]
- Updated dependencies [0cbe5b4]
- Updated dependencies [381e665]
- Updated dependencies [ffa7fee]
- Updated dependencies [229139e]
  - @workspace/contracts@1.0.0
  - @workspace/db@1.0.0
  - @workspace/auth@1.0.0
  - @workspace/http@1.0.0
  - @workspace/telemetry@1.0.0
  - @workspace/messaging@1.0.0
  - @workspace/config@1.0.0
  - @workspace/logger@1.0.0
