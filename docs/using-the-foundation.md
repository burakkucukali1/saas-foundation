# Using the foundation

How to build a product on this repository: what you get, how to start a copy, the common changes step by step, and how to keep the copy in step. For the why behind each part, follow the ADR links.

## What a product gets

- **Sign-in** through Keycloak, with a backend-for-frontend that keeps tokens out of the browser.
- **Tenants**: a registry, memberships managed in the web app by users whose roles allow it (owners by default), pool or silo placement, and a provisioning saga. A signed-in user without a tenant makes one for themselves on the app's home (`/app`), starts on a one-member plan and gets a welcome email ([ADR 0039](adr/0039-self-service-tenants.md)).
- **Tenant isolation** down to PostgreSQL row-level security.
- **Authorization**: a permission catalog in code, roles as data (several permissions each, editable in the web app), scoped assignments, cached decisions.
- **Plans and usage limits** (entitlement), **audit records** and **notifications** by email.
- **Billing**: subscriptions bought on a payment provider's hosted pages set the tenant's plan; a fake provider for development and tests, Stripe as the first real one ([ADR 0037](adr/0037-billing-and-the-payment-provider-port.md)).
- **Operator actions** in `pnpm cli` (list and show tenants, list members, show and change a plan), as the operator's own Keycloak client, each one recorded in the tenant's audit trail ([ADR 0038](adr/0038-operator-actions-as-a-service-client.md)).
- **Events** with an outbox, an inbox, retries and dead-letter queues.
- **A service template** (`pnpm service:new`) with all of the above wired in, and its tests.
- **A web app** with a design-token theme, components, a public landing page with a header of its own, the signed-in app's frame (a collapsible sidebar, a header with a user menu), a language menu and Light, Dark or System mode in both headers, three locales (English, German, Turkish), a typed API client and a tenant switcher; the Keycloak login page uses the same theme.
- **Observability**: traces, logs and metrics end to end, a dashboard and two alerts, error reports to Sentry when `SENTRY_DSN` is set, and an export to Grafana Cloud when its keys are set.
- **CI**, image scanning with SBOMs, a secret scan, a release workflow, and a local stack with one command.

## What it deliberately does not give

- **No product domain.** No business vocabulary; the sample's "notes" exist only to be replaced ([ADR 0003](adr/0003-distribute-foundation-by-copy.md)).
- **No hosting.** No cloud, Kubernetes, TLS certificates, contact points for alerts or production Keycloak. The local stack is for development and CI only ([ADR 0005](adr/0005-local-infrastructure.md)). A proxy, load balancer or CDN that a product puts in front of the web app must leave `Referer`, or its query, out of its access logs: requests from an invitation page carry the invitation's token there ([ADR 0045](adr/0045-return-path-keeps-the-query.md)).
- **No card data and no provider in the web app.** Payment happens on the provider's pages only; billing sells one example plan (`team`).
- **No platform administration**: no admin UI, no route to revoke a user's sessions, no self-registration in Keycloak (a tenant of one's own needs an account and a verified address) and no tenant deletion.
- **No shared runtime package** that products upgrade. Fixes are ported by hand (below).

## Start a product from a copy

The root [README](../README.md#start-a-new-product-from-a-copy) has the exact commands; CI proves them on every change with `pnpm copy:drill`. In short:

```mermaid
flowchart LR
  A["git clone --depth 1"] --> B["record FOUNDATION_BASE,<br/>fresh git history"]
  B --> C["pnpm project:init --name my-product --port-base 16000"]
  C --> D["pnpm install, pnpm format"]
  D --> E["pnpm project:remove-sample<br/>(optional)"]
  E --> F["pnpm env:init"]
  F --> G["pnpm verify,<br/>first commit, private repo"]
```

- `project:init` renames the project name (in each spelling), the display name and the package scope everywhere except `docs/adr/`, `CHANGELOG.md` and `FOUNDATION_BASE`, and writes `project.config.json`. `pnpm copy:drill` fails on any old name left ([ADR 0032](adr/0032-complete-project-rename.md)). A different `--port-base` lets the copy run next to the foundation on one machine.
- Keep the foundation's ADRs and number your own after them.
- Never copy `node_modules`, `.turbo`, `.env` or Docker volumes. Create a fresh `.env` with `pnpm env:init`.

## Add a service

```sh
pnpm service:new orders             # services/orders
pnpm service:new demo --example     # examples/demo
```

The command copies `tooling/service-template`, adds the service's permissions to the catalog and their labels to the web app's messages, and prints the next steps. In order:

1. `pnpm install`.
2. Replace the notes slice (domain, application, infrastructure, presentation, migrations) with the service's own. Then `pnpm --filter @workspace/<name>-service openapi`.
3. Keep its permissions in `packages/contracts/src/permissions.ts`, between `// <name>:begin` and `// <name>:end`, and their labels in every file of `apps/web/messages`.
4. **Access:** set `OIDC_ISSUER` and `ACCESS_URL` (the access service) for the service. It requires a token and asks the access service for every operation.
5. **Database:** add the name to `SERVICES` in `infra/postgres/init/10-service-databases.sh`, and `<NAME>_MIGRATOR_PASSWORD` and `<NAME>_APP_PASSWORD` to `infra/compose.yaml` and `.env.example`, unless it is already provisioned.
6. **Broker:** add the name to `SERVICES` in `infra/rabbitmq/provision.sh`, and `RABBITMQ_<NAME>_PASSWORD` to the `rabbitmq` service in `infra/compose.yaml` and to `.env.example`, unless it is already provisioned. The service's `RABBITMQ_URL` uses the user `<name>`.
7. `pnpm env:init` and `pnpm infra:provision`.
8. Optional, to run it with `web:dev`: add it to `LOCAL_SERVICES` in `tooling/scripts/src/web/local-services.ts` with a port offset in `tooling/scripts/src/infra/ports.ts`. If it calls another service on its own behalf, give it a client `<name>-service` in the realm file (copy `tenancy-service`), `<NAME>_CLIENT_SECRET` in `infra/compose.yaml` and `.env.example`, and `requires` plus `SERVICE_CLIENT_SECRET` in its `LOCAL_SERVICES` entry; then `pnpm env:init` and `pnpm infra:up` ([ADR 0034](adr/0034-service-identities-with-client-credentials.md)).
9. `pnpm verify` and `pnpm test:integration`.

The generated service's `README.md` explains its access, tenant data, placement, events and layers. If you change the template, change `examples/sample` the same way: `pnpm check:template` keeps them equal. The template takes its outside dependencies from the default catalog in `pnpm-workspace.yaml` (`"zod": "catalog:"`), so a version bump changes only the catalog ([ADR 0029](adr/0029-template-versions-in-a-pnpm-catalog-and-delivery-checks.md)). Details: [ADR 0007](adr/0007-service-template.md).

## Add a permission

1. Add the key and its description to `PERMISSIONS` in `packages/contracts/src/permissions.ts`, inside your service's block. The key is `<service>.<resource>.<action>`; the service that checks it comes first.
2. Say what people read for it: a label and a description in every file of `apps/web/messages`, under `permissions.codes`, and a name for a new service under `permissions.areas` ([ADR 0060](adr/0060-role-names-and-permission-labels-in-every-language.md)). A test fails until every language has them.
3. Name it in the operation that needs it, in `src/presentation/http/operations.ts` (`permission`, and optionally `resource`). The service refuses to start with a permission that is not in the catalog.
4. Owners hold it at once (`owner` holds every permission). Other roles get it when someone adds it to them.
5. Never reuse a removed key for a new meaning: roles that still name it would grant it again.

Details: [ADR 0013](adr/0013-access-and-authorization.md).

## Add an event

1. **Publish:** define the type and its Zod payload in the service's `src/application/events.ts`. The type is a past-tense fact that starts with the service's name and ends with a version: `<service>.<thing>.<happened>.v1`. In the repository, write it with `enqueueEvent(client, event)` in the same transaction as the change. The relay in `main.ts` publishes it.
2. **Share it:** if other services consume it, put the type and payload schema in `packages/contracts` (as `tenancy-v1.ts`, `access-v1.ts`, `entitlement-v1.ts` do). A new type in one of the shared catalogs (`TENANCY_EVENTS`, `ACCESS_EVENTS`, `ACCESS_EVENTS_V2`, `ENTITLEMENT_EVENTS`, `BILLING_EVENTS`) must also be audited: add it to `services/audit/src/presentation/messaging/audit-handlers.ts`, or the audit service's test fails ([ADR 0020](adr/0020-audit-records.md)). A new catalog goes into that test's list too. Give it a sentence on the activity page as well: in `apps/web/src/lib/activity.ts` and in every file of `apps/web/messages` ([ADR 0061](adr/0061-an-activity-page-that-says-who-did-what.md)).
3. **Consume:** in the consuming service, add a handler made with `eventHandler(schema, handler)` to the handlers given to `startConsumer` in `main.ts`. The bindings come from the handlers. A handler must be safe to run twice; only its database transaction rolls back on retry. In a service made from the template, a handler that writes tenant data gets the tenant's pool from `tenantPools`, because the consumer's own transaction runs on the service's database.
4. **Evolve:** change a payload only compatibly (add optional fields), or publish `.v2` alongside `.v1`. `access.role.changed.v2` is the worked example ([ADR 0036](adr/0036-role-changes-before-and-after.md)): a new catalog and file in `@workspace/contracts` next to the old ones, both published in one transaction, the old one still consumed where it is enough, and audit acknowledging the old one so each change is recorded once.
5. The broker user may publish only types starting with the service's name, so no infrastructure change is needed.

Details: [ADR 0012](adr/0012-messaging-outbox-inbox-and-dead-letters.md) and `packages/messaging/README.md`.

## Add an operator action

1. **Endpoint:** add an operation to the service's `operatorOperations` (`src/presentation/http/operations.ts`), under `/operator/...`, with no permission and `authenticated: true`. The group is registered with `authorize: callingServiceGuard(OPERATOR_SERVICE)`, so only the client `operator-service` gets an answer; the handler reads the operator's client id after `requireCallingService`.
2. **Record it:** give the action a value in the service's operator event contract (`TENANCY_OPERATOR_ACTIONS` or `ENTITLEMENT_OPERATOR_ACTIONS` in `@workspace/contracts`, and its local copy in the service). Write `<service>.operator.acted.v1` to the outbox of every tenant touched, before the answer: in the transaction of the change, or, for a read, in the tenant's transaction first. A service without such an event gets one, which the audit service then records (see Add an event).
3. **Command:** add the command to `tooling/scripts/src/operator/operator-args.ts`, the call to `operator-api.ts`, the dispatch to `operator-run.ts`, and the test to `tooling/scripts/test/operator-cli.test.ts`.
4. Update the `pnpm cli` rows in [running-and-checking.md](running-and-checking.md#every-pnpm-command).

Details: [ADR 0038](adr/0038-operator-actions-as-a-service-client.md).

## Add a migration

1. Create `migrations/<13-digit millisecond timestamp>_<name>.sql` in the service, later than its last one, for example `1767100000000_add-due-dates.sql`. Plain SQL, no generator.
2. A migration is forward-only: no down section. Each runs in its own transaction. The runner refuses statements that end or split it, session state other than `SET LOCAL` (also `SET LOCAL ROLE` and `SET LOCAL SESSION AUTHORIZATION`, so the migrator owns everything), `RESET`, `DISCARD`, `set_config(…, false)`, `BEGIN ATOMIC` bodies (use dollar quotes), and a `NO FORCE` or `DISABLE` without the `FORCE` or `ENABLE` after it.
3. A new tenant table needs `tenant_id uuid NOT NULL` leading its primary key and indexes, `ENABLE` and `FORCE ROW LEVEL SECURITY`, and the tenant policy. Copy the pattern from an existing migration.
4. A backfill under `FORCE` sees no rows: wrap it in `NO FORCE` / `FORCE` in the same migration ([ADR 0011](adr/0011-data-backfills-under-row-level-security.md)).
5. Never edit a migration that has run anywhere; it would not run again. Write a new one.
6. Migrations run as `<service>_migrator` with `pnpm web:dev` (locally). A service made from the template also migrates its silo databases (`migrateServiceAndSilos`); provisioning migrates a new silo database when it creates it. `pnpm test:integration` runs them in a container.

## Add a frontend page

1. Pages live under `apps/web/src/app`, in two route groups ([ADR 0042](adr/0042-public-pages-and-the-app-area.md)): public pages (the landing page at `/`) under `(public)/`, with a header only; signed-in pages under `(app)/`, with the sidebar. Tenant pages go under `src/app/(app)/t/[tenantSlug]/`. A signed-in user's home is `/app`.
2. A page gets data only through `src/server/session.ts`, `src/server/tenant-data.ts` and `src/server/account-data.ts`, which never return tokens. `pages-get-no-tokens` (`pnpm check:deps`) enforces this.
3. Start a tenant's page with `tenantViewer()` (`t/[tenantSlug]/viewer.ts`): it sends visitors to the login and hides the tenant from everyone but its members. Never trust a tenant id from the browser.
4. Browser calls go to JSON route handlers under `src/app/api/` (`route.ts`). Pages and route handlers reach the services through `src/server/tenant-data.ts` and the user's account through `src/server/account-data.ts`. Both use `src/server/service-client.ts`, which adds the user's token to `createApiClient` from `@workspace/web-core`; the client validates every answer with Zod. In the browser, the same client calls the route handlers.
5. Style only with token classes and `@workspace/ui` components; literal colors and lengths fail lint (`theme/no-literal-styles`).
6. Put every visible text in `apps/web/messages/*.json`, under the same key in every locale ([ADR 0056](adr/0056-every-text-in-english-german-and-turkish.md)). Users read "workspace", never "tenant" ([ADR 0054](adr/0054-one-look-and-the-word-workspace.md)).
7. Give it a link in the sidebar: an item in `navigationOf()` and a line for its title in `lib/navigation.ts`, an icon in `_shell/app-sidebar.tsx`, and its words under `layout` in every locale ([ADR 0051](adr/0051-app-frame-with-the-shadcn-sidebar.md)). If a page shows nothing without a permission, name it in the item's `needs`, and the link is hidden from everyone else ([ADR 0062](adr/0062-members-roles-and-activity-in-the-sidebar.md)). `/t/[tenantSlug]/projects` is an empty page waiting for the product's first area: replace it.
8. Start the page with `PageHeader` (`_shell/page-header.tsx`), put its parts in cards, and build forms from `Field`, `FieldDescription` and `FieldError`. Without data yet, show `Empty` (icon, title, one sentence) instead of a blank card. An action that takes something away for good asks first, with `AlertDialog`. An action on a row with only an icon is an `IconButton` (`_shell/icon-button.tsx`): it has a name and a tooltip.
9. Add a Playwright test in `apps/web/e2e/` if the page is a critical flow, and run `pnpm web:e2e`.

Details: [ADR 0016](adr/0016-frontend-foundation.md).

### Add a setting

1. Pick the section: General (basics and preferences), Profile, Security, or Danger zone (what ends or deletes something). Who works in a workspace and what they did, its members, roles and activity, are pages of their own in the sidebar instead ([ADR 0062](adr/0062-members-roles-and-activity-in-the-sidebar.md)). The pages are in `apps/web/src/app/(app)/t/[tenantSlug]/settings/` and `apps/web/src/app/(app)/account/`; what both share is in `(app)/_settings/` ([ADR 0050](adr/0050-settings-area-and-the-account-in-keycloak.md)).
2. Put it in a `Card` with a title and one line that explains it, and show what it does when its data is missing, hidden from the role, or could not be loaded.
3. An action that ends or deletes something asks first with `AlertDialog`; see `settings/danger-zone/cancel-subscription.tsx`.
4. A new section is a key in `SETTINGS_SECTIONS` (`apps/web/src/lib/settings.ts`), an icon in `settings-nav.tsx`, its words in every locale, and a page at both addresses.
5. A control that needs a permission goes inside `<Can all={['<permission>']}>` (`_shell/permissions.tsx`), which leaves it out for everyone else. The service still checks the request itself. It works below `PermissionsProvider`, which the layout of the members, roles and activity has (`t/[tenantSlug]/(team)/layout.tsx`); without one the control is hidden from everyone. For a page elsewhere, add the provider to its layout in the same way.

### Show the result of an action

1. Call `useToasts()` (`apps/web/src/app/_shell/use-toasts.ts`) in the client component: `success` when it worked, `failure(error, what)` when it did not. `failure` adds the reason from the problem's code or status; give it your own words for a reason that means something special here.
2. Keep what is wrong with a field at the field, and "could not be loaded" in the panel.
3. When two problems share a status and the user must be told which, give the `HttpProblem` a `code` in the service, and add the code to `apps/web/src/lib/failure.ts` and its words to `errors.reasons` in every locale ([ADR 0049](adr/0049-toasts-and-problem-codes.md)).

## Switching the payment provider

The billing service talks to providers through one port, `PaymentProvider` in `services/billing/src/application/provider.ts` ([ADR 0037](adr/0037-billing-and-the-payment-provider-port.md)). Choose one with `BILLING_PROVIDER`:

- `none` (the default): the billing panel says nothing can be bought.
- `fake`: in memory, with its own hosted pages; `web:dev` and `web:e2e` use it. It runs only with `NODE_ENV` `development` or `test`.
- `stripe`: set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `STRIPE_PRICES` (`team=price_…`, one price per plan in `BILLING_PLANS`). In Stripe, point a webhook endpoint at `https://<billing>/webhooks/stripe` with the `customer.subscription.*`, `checkout.session.completed` and `invoice.*` events, and turn on the customer portal. Before going live, run the test-mode suite with test keys (below).

To use another provider:

1. Add `services/billing/src/infrastructure/<provider>/` with its settings (Zod) and an adapter that implements `PaymentProvider`. Verify the webhook signature in the adapter, and turn each delivery into a subscription, invoice or ignored event. Only that folder may import the provider's SDK: add the SDK to the `payment-sdk-only-in-its-adapter` rule in `.dependency-cruiser.mjs`.
2. Run the shared contract suite against it (`test/support/payment-provider-contract.ts`): `webhookContract` with signed sample deliveries, and `apiContract` against the provider's test mode, skipped without its keys.
3. Add the provider's name to `BILLING_PROVIDER` in `src/config.ts` and choose the adapter in `src/main.ts`.
4. Map its prices to the plans in its settings. A new plan goes into `BILLING_PLANS` (`src/domain/billing.ts`) with the entitlement plan it pays for, which must exist in `services/entitlement/src/domain/catalog.ts`.

Customers and subscriptions are kept per provider (`provider_refs`), so a tenant moved to another provider starts with a new checkout. Moving live subscriptions between providers is not supported.

To check Stripe against its test mode: `STRIPE_TEST_SECRET_KEY` (an `sk_test_…` or `rk_test_…` key) and `STRIPE_TEST_PRICES` (`team=price_…` of the test account) in your shell, then `pnpm --filter @workspace/billing-service test:integration`. Without them the suite is skipped.

## Add a locale

1. Add the code to `LOCALES` in `apps/web/src/i18n/locales.ts`, and its flag to `LOCALE_FLAGS` there: an SVG file in `apps/web/public/flags/` ([ADR 0051](adr/0051-app-frame-with-the-shadcn-sidebar.md)).
2. Add the code to `LOCALES` in `services/notification/src/domain/notification.ts`; the type checker then names every email template that lacks it. Widen the `locale` checks of its tables in a migration, as the four `17675…_turkish-….sql` files there do. Add the code to `INVITATION_LOCALES` in `services/tenancy/src/domain/invitation.ts` and to `EMAIL_LOCALES` in `apps/web/src/lib/tenant-schemas.ts`. Run `openapi` in both services. Tests require all lists to match.
3. Add `apps/web/messages/<code>.json` with the same keys as `en.json`, its import to `MESSAGES` in `apps/web/src/i18n/request.ts`, and the new language's own name under `locales` in every file.
4. Add the code to `supportedLocales` in `infra/keycloak/realms/saas-foundation-realm.json` and to `locales=` in the `theme.properties` of `infra/keycloak/themes/app/login` and `email`, and add `messages/messages_<code>.properties` to both with the same keys as the English files ([ADR 0026](adr/0026-keycloak-login-theme.md)). `pnpm infra:up` applies the realm's languages to an existing realm.
5. Names of roles ([ADR 0060](adr/0060-role-names-and-permission-labels-in-every-language.md)): add the code to `LOCALES` and a name to `SYSTEM_ROLES` in `packages/contracts`, to `NAMES` in `services/access/src/infrastructure/postgres-access-store.ts`, to `draftOf` in `apps/web/src/lib/role-form.ts` and to `NOTES` in `tooling/scripts/src/service/permission-messages.ts`. Write an access migration that gives every role a name in the new language, widens the check `roles_names_valid` and adds a unique index `roles_name_<code>_unique`. Run `openapi` in access.
6. `pnpm verify` and `pnpm test:integration`: tests fail when the locales' keys differ, when role names have no unique index in a language, when an email template lacks a locale, or when the realm, the Keycloak themes or their messages miss one.

The locale comes from the language switcher's cookie, else the browser's `Accept-Language`; URLs carry no locale ([ADR 0025](adr/0025-app-layout-and-viewer-preferences.md)). Picking a language applies it ([ADR 0040](adr/0040-language-switch-applies-on-pick-and-one-local-origin.md)). The switcher is a menu in the header of both layouts, with the current language's flag and code; each language is named in itself ([ADR 0044](adr/0044-language-menu.md)). The switch returns to the same page with its query string, so an invitation link keeps its token; only a same-origin relative path is accepted as the way back, for the switch and for login ([ADR 0045](adr/0045-return-path-keeps-the-query.md)). A new locale appears in it by itself, from `LOCALES` and its `locales.<code>` message. The login page gets it as `ui_locales`.

## Change the theme

1. Change values in `packages/design-tokens/tokens.json`. Keep its keys: they are fixed by the schema. Colors are lowercase `#rrggbb`, lengths `rem`. `color` holds the light colours, `colorDark` the dark ones, with the same keys ([ADR 0043](adr/0043-dark-and-light-mode.md)).
2. The web app regenerates `src/app/theme.css` before `next dev` and `next build`. `pnpm keycloak:theme` regenerates the login page's stylesheet and Keycloak's email templates; forgetting it fails `pnpm verify` ([ADR 0026](adr/0026-keycloak-login-theme.md), [ADR 0048](adr/0048-email-provider-port-and-resend.md)).
3. `pnpm ui:test` runs the component tests with a fixture theme and an accessibility check, in light and dark mode, an open menu and toasts included ([ADR 0047](adr/0047-open-menus-error-boundaries-and-current-image-packages.md)).

Viewers pick Light, Dark or System in the header of both layouts; the browser keeps the choice, and next-themes applies it before the page paints ([ADR 0043](adr/0043-dark-and-light-mode.md)). Without JavaScript the pages follow the system's colour scheme as a whole, and the header shows no button that needs a script: the theme, language and user menus and the sidebar's toggle are hidden, the sidebar stays open, the language form takes the menu's place, the tenant switcher shows links, and an error page's retry is a link. The signed-in area's forms need JavaScript, and a notice there says so. The Keycloak login page follows the system's colour scheme, since it cannot read the app's choice ([ADR 0046](adr/0046-the-system-colour-scheme-without-javascript.md)).

Every component takes its values from the tokens, so one file restyles the app. Details: [ADR 0016](adr/0016-frontend-foundation.md).

The components are shadcn/ui's; the colour keys are shadcn's variable names (`background`, `card`, `primary`, `destructive`, …), written to `:root` from the file. To add a component, run `pnpm dlx shadcn@4.24.1 add <name>` in `packages/ui`, point its `cn` import at `../lib/utils.ts`, and replace shadows and arbitrary values with token classes; lint and `pnpm ui:test` refuse what is missed ([ADR 0041](adr/0041-shadcn-components-from-the-theme-file.md)).

## Keep a copy in step

A copy does not receive updates by itself ([ADR 0003](adr/0003-distribute-foundation-by-copy.md)).

1. `FOUNDATION_BASE` in the copy holds the foundation commit it started from.
2. In the foundation, `git diff <FOUNDATION_BASE>..<newer commit>` shows what changed. `CHANGELOG.md` and [the stage log](stage-log.md) summarize it.
3. Apply the parts you want in the product, adapting names. Then update `FOUNDATION_BASE`.
4. Run `pnpm verify`, `pnpm test:integration` and `pnpm web:e2e` in the product.

## Deferred

The main open items from the [stage log](stage-log.md), by area, with the reason they wait. Items that a later stage already did are left out; smaller ones (test gaps, security lows) are only in the stage log. What to do about the ones a product will need first (self-registration, reserved slugs and the like), with when and how, is in [future work](future-work.md).

| Area           | Deferred                                                                                                                                                                                                                                                                                                                                              | Why it waits                                                                                                                                                                                                                                            |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Future work    | Public self-registration; reserved slugs; slugs kept by failed sign-ups; operators named individually in the audit trail                                                                                                                                                                                                                              | Each item says when it becomes necessary and how to do it: [future work](future-work.md)                                                                                                                                                                |
| Identity       | Per-service token audiences or a token exchange                                                                                                                                                                                                                                                                                                       | Needed before production, or once services are run by others ([0013](adr/0013-access-and-authorization.md))                                                                                                                                             |
| Identity       | Service identities beyond tenancy's (the notification dispatcher, usage recording)                                                                                                                                                                                                                                                                    | Each needs its own service-only endpoint and rule; until then every owner may record usage for their own tenant ([0019](adr/0019-entitlement-and-metering.md)). Tenancy's identity is in [0034](adr/0034-service-identities-with-client-credentials.md) |
| Administration | The administrative session revocation route; platform administration                                                                                                                                                                                                                                                                                  | Needs platform-wide authorization, which per-tenant decisions do not cover ([0009](adr/0009-authentication.md), [0013](adr/0013-access-and-authorization.md))                                                                                           |
| Access         | Paging the role list; offering only the permissions the editor holds                                                                                                                                                                                                                                                                                  | When a product needs them                                                                                                                                                                                                                               |
| Access         | A per-subject limit on the decision cache                                                                                                                                                                                                                                                                                                             | Only if cache flooding turns out to matter                                                                                                                                                                                                              |
| Access         | Filling the names of roles made while the service was being replaced, then requiring the column                                                                                                                                                                                                                                                       | A later migration; it must handle a name that another role has taken meanwhile ([0060](adr/0060-role-names-and-permission-labels-in-every-language.md))                                                                                                 |
| Tenancy        | Refusing a role to someone who is not a member, in access itself                                                                                                                                                                                                                                                                                      | The web app checks it; access keeps the memberships now ([0057](adr/0057-one-owner-and-what-every-member-may-read.md))                                                                                                                                  |
| Tenancy        | Passing ownership to another member                                                                                                                                                                                                                                                                                                                   | Needs its own decision ([0057](adr/0057-one-owner-and-what-every-member-may-read.md))                                                                                                                                                                   |
| Tenancy        | Retention of old invitations                                                                                                                                                                                                                                                                                                                          | When a product needs them ([0035](adr/0035-invite-members-by-email.md))                                                                                                                                                                                 |
| Tenancy        | Moving tenants between placements, deleting tenants                                                                                                                                                                                                                                                                                                   | Not needed for Phase 1                                                                                                                                                                                                                                  |
| Tenancy        | Silo databases for a service added after its silo tenants were provisioned                                                                                                                                                                                                                                                                            | No such case yet                                                                                                                                                                                                                                        |
| Tenancy        | A database role for creating silo databases outside local development                                                                                                                                                                                                                                                                                 | Comes with hosting; locally the superuser does it                                                                                                                                                                                                       |
| Messaging      | Keying the inbox on the event type too                                                                                                                                                                                                                                                                                                                | A change to every consumer; recorded as a known limitation ([0020](adr/0020-audit-records.md))                                                                                                                                                          |
| Messaging      | The broker's `max_message_size`; replaying dead letters                                                                                                                                                                                                                                                                                               | Needs a RabbitMQ configuration file; no replay tool yet                                                                                                                                                                                                 |
| Entitlement    | An actor on `plan.changed`, a role for plan changes, a tenant-exists check                                                                                                                                                                                                                                                                            | Comes with an admin console                                                                                                                                                                                                                             |
| Entitlement    | Backfilling the members gauge for older tenants; retention of counters                                                                                                                                                                                                                                                                                | Only matters for data from before Stage 12                                                                                                                                                                                                              |
| Audit          | An actor on every event (those about roles, members and invitations have one); retention and erasure; tamper evidence against the owner; a backfill                                                                                                                                                                                                   | Each needs an envelope change or new event versions ([0020](adr/0020-audit-records.md))                                                                                                                                                                 |
| Notification   | Retention; an operator view and an alert for failed deliveries; a signed one-click unsubscribe (RFC 8058); notifications to one person; tenant names from events; a leased claim instead of a held lock; re-checking `notification.notifications.read` on `access.role.changed.v1` (until then someone who loses the permission keeps getting emails) | Come with a real mail provider or later needs ([0021](adr/0021-notifications.md))                                                                                                                                                                       |
| Web            | A second theme; themes for the account and admin consoles and emails                                                                                                                                                                                                                                                                                  | When a product needs them ([0016](adr/0016-frontend-foundation.md))                                                                                                                                                                                     |
| Web            | `Strict-Transport-Security`                                                                                                                                                                                                                                                                                                                           | Comes with hosting (TLS)                                                                                                                                                                                                                                |
| Web            | The web app's logs in Loki                                                                                                                                                                                                                                                                                                                            | Next.js bundles Pino, which the log export does not reach yet ([0017](adr/0017-observability-end-to-end.md))                                                                                                                                            |
| Observability  | Contact points and notification policies for alerts; a viewer-only Grafana account for tests                                                                                                                                                                                                                                                          | Come with hosting                                                                                                                                                                                                                                       |
| Releases       | Image signing, provenance attestations, SBOMs attached in the registry, `latest` tags; pushing from a job that runs no repository code; tag rulesets                                                                                                                                                                                                  | Come with hosting; tag rulesets are not available on GitHub Free for a private repository ([0018](adr/0018-releases-images-and-secret-sources.md))                                                                                                      |
| Billing        | Stripe checked against its test mode; prorated plan changes in the app (the portal does them); tax and invoices as PDFs; moving subscriptions between providers                                                                                                                                                                                       | Stripe's test keys are the user's; the rest when a product needs them ([0037](adr/0037-billing-and-the-payment-provider-port.md))                                                                                                                       |
| Platform       | For error tracking: source maps, sampling, tenant and request ids on web events, reports from messaging handlers and the relay                                                                                                                                                                                                                        | See [0027](adr/0027-error-reporting-with-sentry.md)                                                                                                                                                                                                     |

Accepted risks are recorded in the ADRs themselves (for example a token replayable between services through the shared `api` audience, in ADR 0013).
