# @workspace/auth

## 1.0.0

### Minor Changes

- 6662365: Notifications: the tenant's notifications from the entitlement service's events, on the tenant page
  and by email to members who ask, at their verified address, with delivery state and retries.
  `@workspace/auth` exposes the verified email, `@workspace/web-core` sends PUT, and
  `@workspace/testing` starts Mailpit.
- 797a66d: The 23 minor and patch updates of Dependabot's #25 (Next.js 16.5.3, OpenTelemetry 3.2 / 0.303,
  testcontainers 12.2.3, typescript-eslint 8.77 and more), with the two URL checks rewritten for
  `prefer-optional-chain`. The service template and the sample take their outside dependencies from
  pnpm's default catalog, so a bump no longer drifts. `pnpm sentry:check` sends one test error and
  prints only whether Sentry accepted it. Prometheus scrapes the collector's own export counters.
- 5a2aab6: Services call each other with their own identity (docs/adr/0034). `@workspace/auth` gets
  `clientCredentialsTokens`, `callingService` and `requireCallingService`. Access's removal
  reservation (`POST /v1/tenants/{id}/removals`) takes only tenancy's service token. Tenancy needs
  `SERVICE_CLIENT_SECRET`. The realm gets the `tenancy-service` client, and `pnpm infra:up` applies it
  to an existing realm.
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
- 229139e: Members with names, addresses, join date and role badges, and invitations with a role from a dialog
  (docs/adr/0052). `tenancy.member.added.v1` has a new optional field, `grant`, which older consumers
  refuse: update access, entitlement, audit and notification first, then tenancy, then the web app. The
  tenancy service has a new optional setting, `DIRECTORY_CLIENT_SECRET`: the secret of the new Keycloak
  client `directory-service`, which may only view users. Without it members are listed by ID. The permission
  `tenancy.members.read` now shows names and email addresses too, also through existing roles. Local
  realms get the client from `pnpm env:init` and `pnpm infra:up`.

### Patch Changes

- Updated dependencies [a33692f]
- Updated dependencies [0e110a1]
- Updated dependencies [ffa7fee]
  - @workspace/http@1.0.0
  - @workspace/logger@1.0.0
