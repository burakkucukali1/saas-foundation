# @workspace/design-tokens

## 1.0.0

### Minor Changes

- 35135e4: Keycloak's login page in the app's look: a login theme `app` that extends `keycloak.v2` with a
  stylesheet generated from the theme file (`keycloakLoginCss`, `pnpm keycloak:theme`), a logo
  area, and English and German. The BFF passes the app's language as `ui_locales`; the test
  Keycloak copies the theme; `pnpm infra:up` applies the realm file's theme and language settings to
  an existing local realm.
- ebd2492: The components are shadcn/ui's, installed with the shadcn CLI and themed only from the theme file
  (docs/adr/0041). The theme file's colour keys are shadcn's variable names (`surface` → `card`,
  `danger` → `destructive`, and new `popover`, `secondary`, `accent`), and `themeCss` writes them to
  `:root` with an `@theme inline` mapping. `Select` became `NativeSelect`. The lint rule
  `theme/no-literal-styles` allows arbitrary variants such as `[&_svg]:`. The page's CSP allows the one
  style attribute that Radix's checkbox needs, by its hash.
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
- 0fb1054: Two-factor authentication with an authenticator app and recovery codes (docs/adr/0053). Users set it up on
  Keycloak's pages, in the app's theme, and see and turn it off on the security page. The notification service
  emails them about each change, which it reads from Keycloak's events: its client `notification-service` needs
  the new right `view-events`, and there is a new optional setting, `ACCOUNT_CHANGES_INTERVAL_MS`. The realm
  needs new settings; local realms get all of it from `pnpm infra:up`. Failed sign-ins now lock an account after
  10 attempts instead of 30. A dialog opened again while it was still closing can be used now.
