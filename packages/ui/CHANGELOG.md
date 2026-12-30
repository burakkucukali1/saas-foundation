# @workspace/ui

## 1.0.0

### Minor Changes

- b00e012: Roles with several permissions, and role editing: `PUT /v1/tenants/{id}/roles/{roleId}` replaces a
  tenant role's name and permissions (no escalation, compare-and-set, `access.role.changed.v1`), and
  the roles list carries every permission of the catalog. The web app's roles panel offers them as
  checkboxes and edits roles inline; `@workspace/ui` adds `Checkbox`.
- 77ca013: The page frame: a header with the language switcher and signing in or out, a collapsible sidebar
  that the browser remembers, links to the tenant's page, roles and members, and a placeholder home
  page. `@workspace/ui` adds `Header`, `Sidebar`, `SidebarHeading`, `NavLink` and `SkipLink`; the
  language is a cookie of the viewer's choice, before `Accept-Language`.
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
- 914dc3b: One look for every page of the app (docs/adr/0054): a shared page header, form fields from shadcn/ui's
  `Field`, one style for role and status badges, and one empty state. The app and its emails say
  "workspace" instead of "tenant"; code, APIs and events do not change. Deleting a role asks first.

### Patch Changes

- cbad17b: The error pages retry with Next.js's `retry`, which fetches the page again, instead of `reset`
  (docs/adr/0047). The service images are built on `node:26.15.1-alpine` and bring their Alpine
  packages up to date (`apk upgrade` in the final `runtime` stage, which `pnpm images:scan` builds
  without the cache and `pnpm check:workflows` requires), which fixes busybox's CVE-2026-124747. `pnpm ui:test` checks
  an open menu with both themes, and every frame's error boundary has a test.
- 0fb1054: Two-factor authentication with an authenticator app and recovery codes (docs/adr/0053). Users set it up on
  Keycloak's pages, in the app's theme, and see and turn it off on the security page. The notification service
  emails them about each change, which it reads from Keycloak's events: its client `notification-service` needs
  the new right `view-events`, and there is a new optional setting, `ACCOUNT_CHANGES_INTERVAL_MS`. The realm
  needs new settings; local realms get all of it from `pnpm infra:up`. Failed sign-ins now lock an account after
  10 attempts instead of 30. A dialog opened again while it was still closing can be used now.
