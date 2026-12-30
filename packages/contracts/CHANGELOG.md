# @workspace/contracts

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
- 57d5eda: Members who are not owners: the tenancy service adds, lists and removes members
  (`/tenants/{id}/members`, guarded by `tenancy.members.read` and `tenancy.members.manage`), asks the
  entitlement service for the plan's member limit, and keeps a member with roles until access has
  taken them away. The web app's tenant page gets a members panel (add with a role, change the role,
  remove), and the account page shows the user's ID.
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
- 229139e: Members with names, addresses, join date and role badges, and invitations with a role from a dialog
  (docs/adr/0052). `tenancy.member.added.v1` has a new optional field, `grant`, which older consumers
  refuse: update access, entitlement, audit and notification first, then tenancy, then the web app. The
  tenancy service has a new optional setting, `DIRECTORY_CLIENT_SECRET`: the secret of the new Keycloak
  client `directory-service`, which may only view users. Without it members are listed by ID. The permission
  `tenancy.members.read` now shows names and email addresses too, also through existing roles. Local
  realms get the client from `pnpm env:init` and `pnpm infra:up`.
