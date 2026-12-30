# @workspace/entitlement-service

## 1.0.0

### Minor Changes

- dcf890f: Entitlement and metering: plans, features and limits in code, the members gauge from tenancy events,
  monthly usage counters with an all-or-nothing limit check, an operator CLI for plans, and a plan panel
  on the tenant page.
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
  - @workspace/authz@1.0.0
  - @workspace/messaging@1.0.0
  - @workspace/config@1.0.0
  - @workspace/logger@1.0.0
