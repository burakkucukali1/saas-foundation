# @workspace/scripts

## 1.0.0

### Major Changes

- 756df21: Version 1.0.0: the first release of the foundation. From here on, a change that a copy cannot take
  without work of its own is a major version. The root `CHANGELOG.md` lists what a copy ports, by
  area, and the known limitations.

### Minor Changes

- 8a999ec: Phase 1 foundation: the first versioned release. Container images of the services with SBOM and
  vulnerability gate, releases from version tags, and checks that no secret lives outside .env and GitHub
  secrets.
- 57d5eda: Members who are not owners: the tenancy service adds, lists and removes members
  (`/tenants/{id}/members`, guarded by `tenancy.members.read` and `tenancy.members.manage`), asks the
  entitlement service for the plan's member limit, and keeps a member with roles until access has
  taken them away. The web app's tenant page gets a members panel (add with a role, change the role,
  remove), and the account page shows the user's ID.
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
- bb22798: An optional export of traces, logs and metrics from the local OpenTelemetry Collector to Grafana
  Cloud over OTLP, on only when `GRAFANA_CLOUD_OTLP_ENDPOINT`, `GRAFANA_CLOUD_INSTANCE_ID` and
  `GRAFANA_CLOUD_API_TOKEN` are set; the local Tempo, Loki, Prometheus and Grafana are unchanged.
  `pnpm infra:*` adds the export's Compose file only then and stops on a partial setting.
  `@workspace/testing` exports `readComposeService`, `findRepositoryRoot` and `pinRyukImage`, and the
  telemetry package gains an integration test of the export against the pinned collector image.
- 797a66d: The 23 minor and patch updates of Dependabot's #25 (Next.js 16.5.3, OpenTelemetry 3.2 / 0.303,
  testcontainers 12.2.3, typescript-eslint 8.77 and more), with the two URL checks rewritten for
  `prefer-optional-chain`. The service template and the sample take their outside dependencies from
  pnpm's default catalog, so a bump no longer drifts. `pnpm sentry:check` sends one test error and
  prints only whether Sentry accepted it. Prometheus scrapes the collector's own export counters.
- 20c5518: The PreToolUse guard allows `git push origin --delete stage/<name>` for one stage branch whose
  pull request from this repository was merged and none is open, read with `gh pr list` at the time
  of the command; every other deletion stays refused.
- eb5cb92: `pnpm project:init` renames the display name (`--display-name`) and every spelling of the name, and
  the local services and the web app carry the name as OpenTelemetry's `service.namespace`;
  `pnpm copy:drill` fails on any old name left (docs/adr/0032).
- 5a2aab6: Services call each other with their own identity (docs/adr/0034). `@workspace/auth` gets
  `clientCredentialsTokens`, `callingService` and `requireCallingService`. Access's removal
  reservation (`POST /v1/tenants/{id}/removals`) takes only tenancy's service token. Tenancy needs
  `SERVICE_CLIENT_SECRET`. The realm gets the `tenancy-service` client, and `pnpm infra:up` applies it
  to an existing realm.
- 4e6b083: Members are invited by email (docs/adr/0035). Tenancy stores invitations with only their token's
  hash, counts open ones as seats of the member limit, and has the notification service email a
  single-use, 7-day link through a new service-only operation. The web app gets an invite form, the
  open invitations and the `/invitations/accept` page. New events `tenancy.invitation.created.v1`,
  `.accepted.v1` and `.revoked.v1`, audited. Adding a member by user ID
  (`POST /tenants/{id}/members`) is removed. Tenancy needs `NOTIFICATION_URL` and `INVITATION_URL`.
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
- 5df1ec8: Every email goes through one provider port in the notification service (docs/adr/0048): Resend when
  `RESEND_API_KEY` is set, SMTP otherwise, with Mailpit as the local default. All emails share one HTML
  and plain-text layout (`@workspace/email-layout`), which also generates Keycloak's email theme.
  System emails are queued with their state; an email the provider refuses is given up at once, any
  other failure is retried with backoff. New emails: two-factor authentication enabled and disabled,
  recovery codes regenerated. Keycloak sends through the same provider.
- `pnpm resend:check` sends the notification service's emails through the real Resend, with the key and
  the sender of `.env`, to Resend's own test addresses only.

### Patch Changes

- 566504b: The push guard lets Claude create and push one new release tag in two exact forms, which CLAUDE.md and
  ADR 0014 allow only after the user confirmed that tag. Every other `git tag` command that writes is now
  refused.
- cbad17b: The error pages retry with Next.js's `retry`, which fetches the page again, instead of `reset`
  (docs/adr/0047). The service images are built on `node:26.15.1-alpine` and bring their Alpine
  packages up to date (`apk upgrade` in the final `runtime` stage, which `pnpm images:scan` builds
  without the cache and `pnpm check:workflows` requires), which fixes busybox's CVE-2026-124747. `pnpm ui:test` checks
  an open menu with both themes, and every frame's error boundary has a test.
- Updated dependencies [a33692f]
- Updated dependencies [797a66d]
  - @workspace/error-reporting@1.0.0
