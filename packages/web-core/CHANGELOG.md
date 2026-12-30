# @workspace/web-core

## 1.0.0

### Minor Changes

- 6662365: Notifications: the tenant's notifications from the entitlement service's events, on the tenant page
  and by email to members who ask, at their verified address, with delivery state and retries.
  `@workspace/auth` exposes the verified email, `@workspace/web-core` sends PUT, and
  `@workspace/testing` starts Mailpit.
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
- 39200f8: A new frame for the signed-in app (docs/adr/0051): shadcn/ui's sidebar with the workspace, icons, groups,
  a collapsed view with tooltips and a sheet on phones; a header with the page's title, flags in the
  language menu and a user menu; pages for projects (empty, for the product to fill) and billing; an
  upgrade button when there is a plan to buy. `@workspace/ui` no longer exports its own `SidebarHeading`
  and `NavLink`, and `Sidebar` is shadcn/ui's. The billing service accepts `/t/<slug>/billing` as a return
  path too: update it before the web app.

### Patch Changes

- ebd2492: The components are shadcn/ui's, installed with the shadcn CLI and themed only from the theme file
  (docs/adr/0041). The theme file's colour keys are shadcn's variable names (`surface` → `card`,
  `danger` → `destructive`, and new `popover`, `secondary`, `accent`), and `themeCss` writes them to
  `:root` with an `@theme inline` mapping. `Select` became `NativeSelect`. The lint rule
  `theme/no-literal-styles` allows arbitrary variants such as `[&_svg]:`. The page's CSP allows the one
  style attribute that Radix's checkbox needs, by its hash.
- cbad17b: The error pages retry with Next.js's `retry`, which fetches the page again, instead of `reset`
  (docs/adr/0047). The service images are built on `node:26.15.1-alpine` and bring their Alpine
  packages up to date (`apk upgrade` in the final `runtime` stage, which `pnpm images:scan` builds
  without the cache and `pnpm check:workflows` requires), which fixes busybox's CVE-2026-124747. `pnpm ui:test` checks
  an open menu with both themes, and every frame's error boundary has a test.
- Updated dependencies [b00e012]
- Updated dependencies [77ca013]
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
  - @workspace/ui@1.0.0
