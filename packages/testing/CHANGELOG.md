# @workspace/testing

## 1.0.0

### Minor Changes

- 6662365: Notifications: the tenant's notifications from the entitlement service's events, on the tenant page
  and by email to members who ask, at their verified address, with delivery state and retries.
  `@workspace/auth` exposes the verified email, `@workspace/web-core` sends PUT, and
  `@workspace/testing` starts Mailpit.
- 35135e4: Keycloak's login page in the app's look: a login theme `app` that extends `keycloak.v2` with a
  stylesheet generated from the theme file (`keycloakLoginCss`, `pnpm keycloak:theme`), a logo
  area, and English and German. The BFF passes the app's language as `ui_locales`; the test
  Keycloak copies the theme; `pnpm infra:up` applies the realm file's theme and language settings to
  an existing local realm.
- bb22798: An optional export of traces, logs and metrics from the local OpenTelemetry Collector to Grafana
  Cloud over OTLP, on only when `GRAFANA_CLOUD_OTLP_ENDPOINT`, `GRAFANA_CLOUD_INSTANCE_ID` and
  `GRAFANA_CLOUD_API_TOKEN` are set; the local Tempo, Loki, Prometheus and Grafana are unchanged.
  `pnpm infra:*` adds the export's Compose file only then and stops on a partial setting.
  `@workspace/testing` exports `readComposeService`, `findRepositoryRoot` and `pinRyukImage`, and the
  telemetry package gains an integration test of the export against the pinned collector image.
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
- da1c452: A settings area with its own sidebar (docs/adr/0050): General, Profile, Security and Danger zone, of a
  tenant and of the account. Users change their name, which Keycloak keeps, and have the password email
  sent to themselves; ending the subscription asks for confirmation. The notification service has the
  new operation `POST /me/password-reset-emails` and a new **required** setting, `SERVICE_CLIENT_SECRET`:
  the secret of the new Keycloak client `notification-service`. Existing realms get the client, the user
  profile and the account roles from `pnpm env:init` and `pnpm infra:up`; elsewhere, create them as in
  the realm file before the new version starts.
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

### Patch Changes

- 5df1ec8: Every email goes through one provider port in the notification service (docs/adr/0048): Resend when
  `RESEND_API_KEY` is set, SMTP otherwise, with Mailpit as the local default. All emails share one HTML
  and plain-text layout (`@workspace/email-layout`), which also generates Keycloak's email theme.
  System emails are queued with their state; an email the provider refuses is given up at once, any
  other failure is retried with backoff. New emails: two-factor authentication enabled and disabled,
  recovery codes regenerated. Keycloak sends through the same provider.
