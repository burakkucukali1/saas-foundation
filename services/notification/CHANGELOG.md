# @workspace/notification-service

## 1.0.0

### Minor Changes

- 6662365: Notifications: the tenant's notifications from the entitlement service's events, on the tenant page
  and by email to members who ask, at their verified address, with delivery state and retries.
  `@workspace/auth` exposes the verified email, `@workspace/web-core` sends PUT, and
  `@workspace/testing` starts Mailpit.
- 4e6b083: Members are invited by email (docs/adr/0035). Tenancy stores invitations with only their token's
  hash, counts open ones as seats of the member limit, and has the notification service email a
  single-use, 7-day link through a new service-only operation. The web app gets an invite form, the
  open invitations and the `/invitations/accept` page. New events `tenancy.invitation.created.v1`,
  `.accepted.v1` and `.revoked.v1`, audited. Adding a member by user ID
  (`POST /tenants/{id}/members`) is removed. Tenancy needs `NOTIFICATION_URL` and `INVITATION_URL`.
- 381e665: Self-service tenants (docs/adr/0039). A signed-in user with a verified address who belongs to no
  tenant makes one on the home page: `POST /api/tenants` forwards to the tenancy service's new
  `POST /tenants`, which runs the provisioning saga with the user as owner and a pool placement, under
  a lock of the user, and answers 201 once the tenant is active. The saga stores its origin, and
  `tenancy.tenant.provisioned.v1` carries it as an optional `origin` field. The entitlement service's
  new consumer `tenancy-tenant-plans` starts a `self-service` tenant on `SELF_SERVICE_PLAN` (`solo`). The
  notification service's new service operation `POST /tenants/{id}/welcome-emails` sends the welcome
  email for tenancy's own token. Tenancy gets the migration `1767300000000_create-self-service.sql`
  (the saga's origin, and the policy `provisioning_sagas_of_owner`) and the setting
  `OWNER_CONFIRMATION_TIMEOUT_MS`. A tenant makes at most `INVITATIONS_PER_DAY` (a new tenancy setting,
  20 by default) invitations in 24 hours, withdrawn ones included (409 after that). `pnpm web:e2e` makes a new fictional user for each run.
- 5df1ec8: Every email goes through one provider port in the notification service (docs/adr/0048): Resend when
  `RESEND_API_KEY` is set, SMTP otherwise, with Mailpit as the local default. All emails share one HTML
  and plain-text layout (`@workspace/email-layout`), which also generates Keycloak's email theme.
  System emails are queued with their state; an email the provider refuses is given up at once, any
  other failure is retried with backoff. New emails: two-factor authentication enabled and disabled,
  recovery codes regenerated. Keycloak sends through the same provider.
- da1c452: A settings area with its own sidebar (docs/adr/0050): General, Profile, Security and Danger zone, of a
  tenant and of the account. Users change their name, which Keycloak keeps, and have the password email
  sent to themselves; ending the subscription asks for confirmation. The notification service has the
  new operation `POST /me/password-reset-emails` and a new **required** setting, `SERVICE_CLIENT_SECRET`:
  the secret of the new Keycloak client `notification-service`. Existing realms get the client, the user
  profile and the account roles from `pnpm env:init` and `pnpm infra:up`; elsewhere, create them as in
  the realm file before the new version starts.
- 0fb1054: Two-factor authentication with an authenticator app and recovery codes (docs/adr/0053). Users set it up on
  Keycloak's pages, in the app's theme, and see and turn it off on the security page. The notification service
  emails them about each change, which it reads from Keycloak's events: its client `notification-service` needs
  the new right `view-events`, and there is a new optional setting, `ACCOUNT_CHANGES_INTERVAL_MS`. The realm
  needs new settings; local realms get all of it from `pnpm infra:up`. Failed sign-ins now lock an account after
  10 attempts instead of 30. A dialog opened again while it was still closing can be used now.

### Patch Changes

- cbad17b: The error pages retry with Next.js's `retry`, which fetches the page again, instead of `reset`
  (docs/adr/0047). The service images are built on `node:26.15.1-alpine` and bring their Alpine
  packages up to date (`apk upgrade` in the final `runtime` stage, which `pnpm images:scan` builds
  without the cache and `pnpm check:workflows` requires), which fixes busybox's CVE-2026-124747. `pnpm ui:test` checks
  an open menu with both themes, and every frame's error boundary has a test.
- 229139e: Members with names, addresses, join date and role badges, and invitations with a role from a dialog
  (docs/adr/0052). `tenancy.member.added.v1` has a new optional field, `grant`, which older consumers
  refuse: update access, entitlement, audit and notification first, then tenancy, then the web app. The
  tenancy service has a new optional setting, `DIRECTORY_CLIENT_SECRET`: the secret of the new Keycloak
  client `directory-service`, which may only view users. Without it members are listed by ID. The permission
  `tenancy.members.read` now shows names and email addresses too, also through existing roles. Local
  realms get the client from `pnpm env:init` and `pnpm infra:up`.
- 914dc3b: One look for every page of the app (docs/adr/0054): a shared page header, form fields from shadcn/ui's
  `Field`, one style for role and status badges, and one empty state. The app and its emails say
  "workspace" instead of "tenant"; code, APIs and events do not change. Deleting a role asks first.
- Updated dependencies [dcf890f]
- Updated dependencies [283f718]
- Updated dependencies [6662365]
- Updated dependencies [57d5eda]
- Updated dependencies [35135e4]
- Updated dependencies [a33692f]
- Updated dependencies [bb22798]
- Updated dependencies [797a66d]
- Updated dependencies [5a2aab6]
- Updated dependencies [4e6b083]
- Updated dependencies [16955b9]
- Updated dependencies [0e110a1]
- Updated dependencies [0cbe5b4]
- Updated dependencies [381e665]
- Updated dependencies [ebd2492]
- Updated dependencies [ab2ea76]
- Updated dependencies [6b79aac]
- Updated dependencies [5df1ec8]
- Updated dependencies [ffa7fee]
- Updated dependencies [229139e]
- Updated dependencies [0fb1054]
  - @workspace/contracts@1.0.0
  - @workspace/db@1.0.0
  - @workspace/auth@1.0.0
  - @workspace/design-tokens@1.0.0
  - @workspace/http@1.0.0
  - @workspace/telemetry@1.0.0
  - @workspace/authz@1.0.0
  - @workspace/messaging@1.0.0
  - @workspace/email-layout@1.0.0
  - @workspace/config@1.0.0
  - @workspace/logger@1.0.0
