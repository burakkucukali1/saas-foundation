# 0026. Give Keycloak's login page the app's look with a login theme generated from the theme file

- Status: Accepted
- Date: 2026-12-27
- Amended by: docs/adr/0046 (the login page takes the dark colours on a dark system), docs/adr/0048 (an email theme, and the mail server of the realm), docs/adr/0053 (three templates and a script of its own), docs/adr/0056 (Turkish)

## Context

Signing in leaves the app for Keycloak's own login page (ADR 0009: the BFF's authorization code
flow with PKCE), which carried Keycloak's branding. The task asked for:

- a Keycloak login theme that matches the app: the same design tokens, a logo area, both locales;
- passwords still entered on the Keycloak page: no password form in the web app, no password
  grant;
- the theme mounted in the local Keycloak setup and the realm configuration, and covered by a test.

Questions: how the theme gets the app's tokens without a second copy of them, how the page gets the
app's language, and how a machine whose realm already exists sees the change (Keycloak imports a
realm file only into a database that lacks the realm; verified by running `pnpm infra:up`: the log
says "Realm 'saas-foundation' already exists. Import skipped").

## Decision

- **A login theme `app` that extends Keycloak's own** (`infra/keycloak/themes/app/login`):
  `parent=keycloak.v2`, its templates and translations unchanged. `styles=css/styles.css
css/app.css` keeps the parent's stylesheet and adds ours after it (Keycloak's theme docs:
  `styles` replaces the parent's list). `darkMode=false`: the theme file has one set of colours. (Since ADR 0046 the generated sheet has the dark set on a dark system; `darkMode=false` keeps PatternFly's own dark styles out.)
  No templates are copied, so a Keycloak upgrade brings its fixes to the login form.
- **The stylesheet is generated from `packages/design-tokens/tokens.json`**:
  `keycloakLoginCss(tokens)` writes the theme's variables (the same names as in the app,
  `--color-primary` and so on) and points PatternFly 5's global variables at them, plus a few rules
  (page background, card border, the logo area, focus ring). `pnpm keycloak:theme` writes
  `resources/css/app.css`. The file is committed so the infrastructure needs no build step, and a
  test fails while it differs from what the theme file generates. It is excluded from Prettier
  (generated, compared byte for byte).
- **The logo area:** `resources/img/logo.svg`, a placeholder shape that the stylesheet uses as a
  mask painted in the primary colour, above the realm's display name. A product replaces the SVG.
- **Languages:** the realm turns internationalization on with `en` and `de` (the web app's
  locales; since ADR 0056 also `tr`), default `en`; the theme declares them in `locales=`. Its own texts are in
  `messages/messages_<locale>.properties` (all files with the same keys). The BFF passes the app's
  language as OpenID Connect `ui_locales` when it starts a login, chosen as for every page (the
  language cookie, then `Accept-Language`, ADR 0025). The login page then speaks the language the
  viewer was reading. A language the realm does not offer falls back to English (tested).
- **Mounting:** Compose mounts `infra/keycloak/themes` read-only at `/opt/keycloak/themes`; the
  realm file sets `loginTheme: app`. The test Keycloak of `@workspace/testing` copies the same
  directory, so integration tests see the same page.
- **Existing local realms:** `pnpm infra:up` applies the realm file's `loginTheme`,
  `internationalizationEnabled`, `supportedLocales` and `defaultLocale`, and nothing else, to the
  running realm through Keycloak's admin CLI inside the container (as it re-applies RabbitMQ's
  settings, ADR 0012). It signs in as the container's bootstrap admin, the password passed through
  `KC_CLI_PASSWORD` (not an argument), and deletes the CLI's token file afterwards. Nothing is
  deleted; no `infra:reset` is needed. The realm file wins: a language or login theme set by hand
  in the local admin console is replaced on the next `infra:up`. Only `infra:up` applies them
  (`infra:provision` re-applies database and broker settings only). The bootstrap admin is used on
  purpose and only for the local stack: a service account with only `manage-realm` would be a new
  realm client to keep for one local step.
- **The theme's name is fixed:** the directory is `app`, and products change its contents (the
  stylesheet through `tokens.json`, the logo, the texts), not its name. `pnpm keycloak:theme` and
  the generator's test use that path.
- **Not done:** no themes for the account console, admin console or emails; no copy of the
  login templates; no password form or password grant anywhere in the web app. The realm's
  `local-dev-cli` client (password grant, local only, ADR 0005) is older and unchanged; the `web`
  client refuses the password grant (tested).

## Consequences

- The login page follows a change of `tokens.json` after `pnpm keycloak:theme`; forgetting it fails
  `pnpm verify`.
- PatternFly's variable names are Keycloak's implementation detail: a Keycloak upgrade that moves
  `keycloak.v2` off PatternFly 5 would leave our stylesheet without effect (the page still works,
  with Keycloak's look). The integration and end-to-end tests then fail and show it.
- Keycloak's theme cache: in `start-dev` themes are not cached, so a changed stylesheet shows on
  reload (not verified beyond the tests' fresh containers).
- `infra:up` now needs the bootstrap admin of the first start to still exist; whoever deleted it
  locally sees `infra:up` fail with the admin CLI's message.
- Verified by:
  - unit tests of the generator: every token is in the sheet, it refers only to variables it
    defines, it follows a changed token, the committed file is current;
  - static tests: the realm selects the theme, Compose mounts it, the theme extends
    `keycloak.v2` after the parent's stylesheet, theme and realm offer the web app's languages,
    and every text exists in every language; tests of the realm settings `infra:up` applies;
  - integration tests against a real Keycloak (`apps/web/test-integration/bff.test.ts`): the
    BFF's login page links the theme's stylesheet after Keycloak's, serves its logo, shows the
    English and German titles for `ui_locales=en|de`, falls back to English, and still signs in;
    they fail without `loginTheme` in the realm (checked);
  - end-to-end tests (`e2e/login-theme.spec.ts`): the computed colours of page, button and logo are
    the theme file's, and switching the app to German shows the login page in German, then signs in.
