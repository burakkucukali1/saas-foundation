# @workspace/web

## 1.0.0

### Minor Changes

- dcf890f: Entitlement and metering: plans, features and limits in code, the members gauge from tenancy events,
  monthly usage counters with an all-or-nothing limit check, an operator CLI for plans, and a plan panel
  on the tenant page.
- 283f718: Audit records: every foundation event recorded once per tenant in an append-only table, checked at
  start-up and in readiness, a cursor-paged read API, and an Activity panel on the tenant page.
  `@workspace/db` exports `databaseUnavailable`.
- 6662365: Notifications: the tenant's notifications from the entitlement service's events, on the tenant page
  and by email to members who ask, at their verified address, with delivery state and retries.
  `@workspace/auth` exposes the verified email, `@workspace/web-core` sends PUT, and
  `@workspace/testing` starts Mailpit.
- b00e012: Roles with several permissions, and role editing: `PUT /v1/tenants/{id}/roles/{roleId}` replaces a
  tenant role's name and permissions (no escalation, compare-and-set, `access.role.changed.v1`), and
  the roles list carries every permission of the catalog. The web app's roles panel offers them as
  checkboxes and edits roles inline; `@workspace/ui` adds `Checkbox`.
- 57d5eda: Members who are not owners: the tenancy service adds, lists and removes members
  (`/tenants/{id}/members`, guarded by `tenancy.members.read` and `tenancy.members.manage`), asks the
  entitlement service for the plan's member limit, and keeps a member with roles until access has
  taken them away. The web app's tenant page gets a members panel (add with a role, change the role,
  remove), and the account page shows the user's ID.
- 77ca013: The page frame: a header with the language switcher and signing in or out, a collapsible sidebar
  that the browser remembers, links to the tenant's page, roles and members, and a placeholder home
  page. `@workspace/ui` adds `Header`, `Sidebar`, `SidebarHeading`, `NavLink` and `SkipLink`; the
  language is a cookie of the viewer's choice, before `Accept-Language`.
- 35135e4: Keycloak's login page in the app's look: a login theme `app` that extends `keycloak.v2` with a
  stylesheet generated from the theme file (`keycloakLoginCss`, `pnpm keycloak:theme`), a logo
  area, and English and German. The BFF passes the app's language as `ui_locales`; the test
  Keycloak copies the theme; `pnpm infra:up` applies the realm file's theme and language settings to
  an existing local realm.
- a33692f: Error reporting to Sentry for the services, the web server and the browser, configured by
  `SENTRY_DSN`, `SENTRY_ENVIRONMENT` and `SENTRY_RELEASE` and off without a DSN. Events are rebuilt
  from an allowlist and redacted with the logger's rules; only the service, the tenant id and the
  request id are attached. The CSP's `connect-src` gains Sentry's origin when a DSN is set, and
  `pnpm web:e2e` reports to a fake Sentry on this machine.
- 4e6b083: Members are invited by email (docs/adr/0035). Tenancy stores invitations with only their token's
  hash, counts open ones as seats of the member limit, and has the notification service email a
  single-use, 7-day link through a new service-only operation. The web app gets an invite form, the
  open invitations and the `/invitations/accept` page. New events `tenancy.invitation.created.v1`,
  `.accepted.v1` and `.revoked.v1`, audited. Adding a member by user ID
  (`POST /tenants/{id}/members`) is removed. Tenancy needs `NOTIFICATION_URL` and `INVITATION_URL`.
- 16955b9: Role changes are audited with what changed (docs/adr/0036). The access service publishes
  `access.role.changed.v2` next to `.v1`: `{ roleId, change, before?, after? }`, with the role's name
  and permissions before and after, also when a role is created. Version 1 is unchanged and still
  drives the decision caches. Audit records version 2 and acknowledges version 1 without recording
  it, so each change is recorded once. Deleting a role is compare-and-set: 409 when it changed
  meanwhile. The activity panel names role changes by the role.
- 0e110a1: A billing service (docs/adr/0037): subscriptions bought on a payment provider's hosted pages set
  the tenant's plan. One port, `PaymentProvider`, with a fake adapter (development and tests, refused
  in production) and Stripe (off unless configured; its calls are unverified until checked against
  Stripe's test mode). Webhooks are verified in the adapter, deduplicated through the inbox, and
  answered by reading the provider's current state, which is published as
  `billing.subscription.changed.v1`. The entitlement service applies it forwards only (ended: the
  default plan) and gets the example plans `solo` and `team`; audit records it. The web app has a
  billing panel and needs `BILLING_URL`. `@workspace/messaging` exports `recordInInbox`;
  `@workspace/http` gets raw-body routes for webhooks. Run `pnpm env:init` and `pnpm infra:provision`
  after pulling.
- 0cbe5b4: Operator actions in `pnpm cli` (docs/adr/0038): `tenants list`, `tenant show`, `members list`,
  `plan show` and `plan change`, next to `tenant create`. The CLI acts as the Keycloak client
  `operator-service` (client credentials, secret `OPERATOR_CLIENT_SECRET`) on operator-only endpoints
  of the tenancy and entitlement services, which answer 403 to every other token. Each action is
  recorded in the touched tenant's audit trail as `tenancy.operator.acted.v1` or
  `entitlement.operator.acted.v1`, which the audit service records and the activity panel labels
  "Operator action". Tenancy gets the policy `tenants_operator_lookup`. `@workspace/auth` exports
  `callingServiceGuard`, `@workspace/db` exports `setTransactionTenant`; `service:new` refuses the
  name `operator`. The e2e tests change plans
  through the CLI; `e2e-operator.ts` is gone. Run `pnpm env:init` and `pnpm infra:up` after pulling.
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
- ebd2492: The components are shadcn/ui's, installed with the shadcn CLI and themed only from the theme file
  (docs/adr/0041). The theme file's colour keys are shadcn's variable names (`surface` → `card`,
  `danger` → `destructive`, and new `popover`, `secondary`, `accent`), and `themeCss` writes them to
  `:root` with an `@theme inline` mapping. `Select` became `NativeSelect`. The lint rule
  `theme/no-literal-styles` allows arbitrary variants such as `[&_svg]:`. The page's CSP allows the one
  style attribute that Radix's checkbox needs, by its hash.
- 9dd1ad7: Public pages have a header of their own, without the sidebar, and `/` is a general SaaS landing page
  with placeholder content (docs/adr/0042). The signed-in app's home moved to `/app`, where "/" sends a
  signed-in user. `CardTitle` takes `asChild`.
- ab2ea76: Dark and light mode (docs/adr/0043): the theme file has a dark colour set (`colorDark`), written to
  `.dark`, and both headers have a Light, Dark or System menu (next-themes, no flash on load). The UI
  package adds shadcn/ui's DropdownMenu.
- 755aabe: The header's language switcher is a shadcn/ui menu with the language icon and the current
  language's name, in both layouts (docs/adr/0044). Picking a language still posts the same form, and
  browsers without JavaScript get the previous select and button.
- f040ac3: Switching the language returns to the same page with its query string, so an invitation link keeps
  its token (docs/adr/0045). The return path after login or a switch accepts only same-origin relative
  paths: control characters and dot segments that lead to another host now return home.
- 6b79aac: Without JavaScript the pages follow the system's colour scheme as a whole, the theme's colours and
  shadcn/ui's `dark:` styles alike, and the header hides the controls that need a script; the
  sidebar stays open (docs/adr/0046). The Keycloak login page takes the dark colours on a dark
  system. `Sidebar` collapses with the `hidden` class instead of the attribute. Without JavaScript
  the tenant switcher shows links, `ErrorFallback` retries with a link (`retryHref`, required), and
  the signed-in area says that its forms need JavaScript.
- ffa7fee: The results of actions are shown as toasts (Sonner through shadcn/ui, docs/adr/0049): success,
  warning and error, in every language, light and dark, closed by themselves, by a button or by the
  keyboard. One helper maps a failed request to a localized reason. A problem may carry a `code` that
  tells it from others with the same status; the tenancy service sends `already-invited`,
  `daily-limit`, `plan-limit`, `slug-taken` and `has-tenant`, the access service `last-owner` and
  `name-taken`. The theme file gains the colours `success` and `warning`: a copy
  adds both to `color` and `colorDark`.
- da1c452: A settings area with its own sidebar (docs/adr/0050): General, Profile, Security and Danger zone, of a
  tenant and of the account. Users change their name, which Keycloak keeps, and have the password email
  sent to themselves; ending the subscription asks for confirmation. The notification service has the
  new operation `POST /me/password-reset-emails` and a new **required** setting, `SERVICE_CLIENT_SECRET`:
  the secret of the new Keycloak client `notification-service`. Existing realms get the client, the user
  profile and the account roles from `pnpm env:init` and `pnpm infra:up`; elsewhere, create them as in
  the realm file before the new version starts.
- 39200f8: A new frame for the signed-in app (docs/adr/0051): shadcn/ui's sidebar with the workspace, icons, groups,
  a collapsed view with tooltips and a sheet on phones; a header with the page's title, flags in the
  language menu and a user menu; pages for projects (empty, for the product to fill) and billing; an
  upgrade button when there is a plan to buy. `@workspace/ui` no longer exports its own `SidebarHeading`
  and `NavLink`, and `Sidebar` is shadcn/ui's. The billing service accepts `/t/<slug>/billing` as a return
  path too: update it before the web app.
- 229139e: Members with names, addresses, join date and role badges, and invitations with a role from a dialog
  (docs/adr/0052). `tenancy.member.added.v1` has a new optional field, `grant`, which older consumers
  refuse: update access, entitlement, audit and notification first, then tenancy, then the web app. The
  tenancy service has a new optional setting, `DIRECTORY_CLIENT_SECRET`: the secret of the new Keycloak
  client `directory-service`, which may only view users. Without it members are listed by ID. The permission
  `tenancy.members.read` now shows names and email addresses too, also through existing roles. Local
  realms get the client from `pnpm env:init` and `pnpm infra:up`.
- 0fb1054: Two-factor authentication with an authenticator app and recovery codes (docs/adr/0053). Users set it up on
  Keycloak's pages, in the app's theme, and see and turn it off on the security page. The notification service
  emails them about each change, which it reads from Keycloak's events: its client `notification-service` needs
  the new right `view-events`, and there is a new optional setting, `ACCOUNT_CHANGES_INTERVAL_MS`. The realm
  needs new settings; local realms get all of it from `pnpm infra:up`. Failed sign-ins now lock an account after
  10 attempts instead of 30. A dialog opened again while it was still closing can be used now.
- 914dc3b: One look for every page of the app (docs/adr/0054): a shared page header, form fields from shadcn/ui's
  `Field`, one style for role and status badges, and one empty state. The app and its emails say
  "workspace" instead of "tenant"; code, APIs and events do not change. Deleting a role asks first.

### Patch Changes

- 12bb6b5: The language switcher works as a viewer uses it (docs/adr/0040): picking a language applies it (from
  the keyboard, Enter does), and the button stays for the keyboard and for browsers without
  JavaScript. Locally, `http://127.0.0.1:<port>` redirects to the `localhost` base URL, whose cookies
  and Origin checks the app uses; before, the switcher was refused there (403).
- cbad17b: The error pages retry with Next.js's `retry`, which fetches the page again, instead of `reset`
  (docs/adr/0047). The service images are built on `node:26.15.1-alpine` and bring their Alpine
  packages up to date (`apk upgrade` in the final `runtime` stage, which `pnpm images:scan` builds
  without the cache and `pnpm check:workflows` requires), which fixes busybox's CVE-2026-124747. `pnpm ui:test` checks
  an open menu with both themes, and every frame's error boundary has a test.
- 5df1ec8: Every email goes through one provider port in the notification service (docs/adr/0048): Resend when
  `RESEND_API_KEY` is set, SMTP otherwise, with Mailpit as the local default. All emails share one HTML
  and plain-text layout (`@workspace/email-layout`), which also generates Keycloak's email theme.
  System emails are queued with their state; an email the provider refuses is given up at once, any
  other failure is retried with backoff. New emails: two-factor authentication enabled and disabled,
  recovery codes regenerated. Keycloak sends through the same provider.
- Updated dependencies [6662365]
- Updated dependencies [b00e012]
- Updated dependencies [77ca013]
- Updated dependencies [35135e4]
- Updated dependencies [a33692f]
- Updated dependencies [bb22798]
- Updated dependencies [797a66d]
- Updated dependencies [ebd2492]
- Updated dependencies [9dd1ad7]
- Updated dependencies [ab2ea76]
- Updated dependencies [6b79aac]
- Updated dependencies [cbad17b]
- Updated dependencies [ffa7fee]
- Updated dependencies [da1c452]
- Updated dependencies [39200f8]
- Updated dependencies [229139e]
- Updated dependencies [0fb1054]
- Updated dependencies [914dc3b]
  - @workspace/web-core@1.0.0
  - @workspace/ui@1.0.0
  - @workspace/design-tokens@1.0.0
  - @workspace/error-reporting@1.0.0
  - @workspace/telemetry@1.0.0
  - @workspace/logger@1.0.0
