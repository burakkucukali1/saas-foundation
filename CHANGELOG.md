# Changelog

Foundation changes that products copied from this repository may want to port (docs/adr/0003).

## Unreleased

Upgrading over all of the entries below at once, in this order, each service with its migrations first and every instance of it replaced: audit, notification and every service of your own that consumes tenancy's, entitlement's or billing's events; then entitlement; then billing; then access; then tenancy; then the realm's languages with the theme; then the web app. Each entry says what goes wrong in another order.

- **Turkish** (ADR 0056): the web app, the emails and Keycloak's login pages and emails speak it, next to English and German. A rule in `CLAUDE.md` asks for every new text in all three, and tests fail when one is missing. Upgrading, in this order: migrate; replace every instance of the notification service, then tenancy; then add `tr` to the realm's supported languages with its theme (locally `pnpm infra:up` does it) and deploy the web app. An older notification service loses emails in Turkish: the ADR says how to go back.
- **One owner, and what every member may read** (ADR 0057). Upgrading, in this order: migrate access and replace every instance of it; then migrate and replace tenancy; then the web app. In another order the members of before are not made known to access. Tenancy answers nothing while it migrates; the ADR says what to do with very many members.
  - Nobody can make another person owner any more: not by a role, nor by an invitation (403). Workspaces that have several owners keep them.
  - Every member of a workspace may see its members, with their names and addresses, and its roles, without a role.
  - **Listing invitations needs `tenancy.members.manage`** (was `tenancy.members.read`).
  - A workspace's role cannot be named like a system role.
  - New: `GET /v1/tenants/{id}/permissions` in access, `POST /tenants/{id}/invitations/{id}/resend` in tenancy, and the event `tenancy.member.confirmed.v1`.
  - Changing the role of the only owner, or removing them, is refused before anything changes.
- **Pages for members, roles and activity** (ADR 0058, 0062), in the workspace group of the sidebar: `/t/{slug}/members`, `/roles` and `/activity`; the overview keeps the plan and the notifications. What a user may not do is not shown any more: a product's own controls can use the same gate, `<Can>`, below a `PermissionsProvider`, which of the pages only these three have so far, in their layout (the sidebar has one for its links only). A sidebar link names its permission in `needs`. An open invitation can be sent again. The anchors `#members` and `#roles` are gone.
- **Icon buttons in the members table** (ADR 0059), with tooltips; the role is changed in a dialog, and the owner's row offers nothing. `IconButton` is there for a product's own tables.
- **Role names and permission labels in every language** (ADR 0060). Upgrading, in this order: replace every instance of the audit service; then migrate access and replace every instance of it; then the web app. In another order, role changes are refused by the audit service and end in its dead-letter queue.
  - A role has a key that never changes and a name in English, German and Turkish. Existing roles keep their name as the key and as the name in every language; someone should edit them once.
  - The API's `name` of a role is deprecated: use `names` and `key`.
  - A role holds at most 190 permissions (was 200).
  - The app shows what a permission is called, never its code. A product's own permissions need a label and a description in `apps/web/messages` (a test says which are missing).
  - New in `@workspace/ui`: `Tabs`.
- **An activity page that says who did what** (ADR 0061), in the reader's language. Upgrading, in this order: audit, entitlement, notification and every service of your own that consumes `tenancy.member.removed.v1`, rebuilt with the new `@workspace/contracts`; then access; then tenancy; then the web app. In another order, removals and role changes end in the dead letters, and a person removed keeps their roles at access; who gave which role is lost if access comes before audit. The page no longer shows roles given or taken before the upgrade, because their records name neither the role nor who did it.
  - New: the event `access.assignments.changed.v2`, `changedBy` in `access.role.changed.v2` and `removedBy` in `tenancy.member.removed.v1`.
  - An event of your own that audit records needs a sentence in `apps/web/src/lib/activity.ts` and `apps/web/messages`; until then it reads "Something else happened."

- **The activity is in the order things happened** (ADR 0063), no longer in the order the audit service recorded them. Migrate audit, then replace every instance of it; with a very large table, stop its instances first. A page cursor made before the upgrade is a 400: start from the first page.
- **The sidebar follows the viewer** (ADR 0064): the link to Activity is there without JavaScript too, and when someone else signs in in another tab, the open ones load again.
- **Wider settings, beside the sidebar** (ADR 0062). A product's own theme file needs `container.xl` (64rem in the foundation's).
- **`Separator`** in `packages/ui`, between the groups of permissions in the role form.
- **A failed rollback says so**: `pnpm cli tenant create` no longer claims "was rolled back" when the rollback failed too. It names both errors; running the same command again finishes it.
- **The inbox tells events apart by type too, and the broker limits message size** (ADR 0065). Every service gets the migration `1767900000000_add-inbox-event-type.sql`: migrate, then replace every instance of the service. Services of your own need the same file, numbered after their latest migration. `recordInInbox` now needs an `eventType`.
  - RabbitMQ refuses a message over 72 KiB. The setting is in `infra/rabbitmq/rabbitmq.conf`; `pnpm infra:up` applies it locally, and a broker elsewhere needs it too.
  - With an inbox so large that building its new key may take more than two minutes, stop the service's instances first: events that wait longer end in the dead letters.
- **The activity says who changed the plan or the subscription, and which role an invitation offers** (ADR 0066). Upgrading, in this order: audit, notification and every service of your own that consumes these events, rebuilt with the new `@workspace/contracts`; then entitlement; then billing and tenancy; then the web app. In another order the events end in the dead letters, and a paid subscription may not change the plan.
  - New optional fields: `actor` in `entitlement.plan.changed.v1` and `billing.subscription.changed.v1`, `role` in `tenancy.invitation.created.v1`. Older records keep their sentences.
  - What someone does on the payment provider's pages, a purchase included, is reported by the provider and names nobody.
- **A role without a membership grants nothing, and a change cannot outlive the right to make it** (ADR 0067). Access checks and writes in one transaction, one change per workspace at a time. Between replacing access and migrating tenancy, in an upgrade from before ADR 0057, nobody has any permission: do the two right after each other.
- **Only the service that measures it records usage** (ADR 0068). `POST /tenants/{id}/usage/{meter}` needs that service's own token; the permission `entitlement.usage.record` is gone, and a role that names it keeps its other permissions. A service of your own that records usage needs a client `<service>-service` and its name in `recordedBy` of the meter. Replace entitlement, then that service, then access: recordings in between are refused and must be tried again.
- **Unsubscribe links, and notifications that end with the permission** (ADR 0069). Every notification email has a link and the headers for a mail client's one-click unsubscribe; whoever loses `notification.notifications.read` gets no more of them.
  - New required settings of the notification service: `NOTIFIER_CLIENT_SECRET` (new Keycloak client `notifier-service`), `UNSUBSCRIBE_SECRET` and `WEB_APP_ORIGIN`. Locally run `pnpm env:init` and `pnpm infra:up`.
  - Replace access, then the web app, then notification. Upgrading over all entries at once, keep the order at the top: notification then tries access's events again until access is replaced, for an hour at most, and the links in emails work once the web app is replaced.
- **After a purchase the upgrade button goes by itself** within seconds of the provider's message, instead of up to five minutes.
- **An email whose text changed between two attempts is sent** under a new idempotency key at Resend (ADR 0070), instead of being given up. Only for emails that may arrive twice.

## 1.0.0

The first release. Stages 15 to 55 come first, grouped by area; a copy made before Stage 15 ports them. Stages 1 to 14 follow, one section each. The [stage log](docs/stage-log.md) has the details of every stage.

### Known limitations at v1.0.0

Before a product is public:

- **Hosting is not set up.** There is no production environment, no TLS or `Strict-Transport-Security`, no backups, no secret store and no recipient for the alerts. The Compose stack is for local development only.
- **Stripe is not tested live.** Its webhooks are tested with signed samples; its API calls have not been checked against Stripe, not even in test mode. `web:dev` and `web:e2e` use the fake provider.
- **A user's token is accepted by every service** (one shared audience). A service that receives it can, for the 5 minutes it lives, act as that user in every other service and change that user's Keycloak account, two-factor authentication included ([ADR 0013](docs/adr/0013-access-and-authorization.md), [0053](docs/adr/0053-two-factor-authentication-in-keycloak.md)).
- The notification service's Keycloak account may manage all users of the realm.
- No email tells a user that an administrator changed their second factor, or that only the recovery codes were removed.
- Neither a workspace nor an account can be deleted. Nothing is cleaned up by age: emails, notifications, invitations and audit records stay.
- Two checkouts started at the same time can both be paid and make two subscriptions.
- Any well-formed workspace address can be taken, `admin` and `support` included, and a failed sign-up keeps its address.
- No limit on sign-in starts (`/auth/login`), on profile changes, or on invitations to one address from several workspaces.

Good to know:

- **Operators appear in the audit trail as one shared identity**, never as the person. An event that ends in the dead-letter queue is missing from it, and the database's owner can alter it unnoticed ([ADR 0020](docs/adr/0020-audit-records.md)).
- Sign-up is closed: an administrator creates users in Keycloak. A signed-in user with a verified address can make one workspace.
- A user's sessions can be ended only at Keycloak ([ADR 0009](docs/adr/0009-authentication.md)).
- A member whose role loses the permission for notifications keeps getting the emails they asked for ([ADR 0021](docs/adr/0021-notifications.md)).
- "Sent" means that the email provider took the email. A bounce afterwards is not known to the app, and operators have no view of failed emails.
- An error in the web app's outermost layout shows Next.js's plain page.
- **Releases:** the release workflow has not run before; the tag `v1.0.0` is its first run. Images are not signed, and only CRITICAL vulnerabilities block a release ([ADR 0018](docs/adr/0018-releases-images-and-secret-sources.md)).

Most of these have an entry in [future work](docs/future-work.md) or in the [handbook's deferred list](docs/using-the-foundation.md#deferred).

### Upgrading a copy

Locally, `pnpm install`, `pnpm env:init`, `pnpm infra:up` and `pnpm infra:provision` do steps 1 to 3. Where a copy already runs, go in this order:

1. **Keycloak.** Add to the realm what the realm file in `infra/keycloak/realms/` has new, except the client `local-dev-cli` and the fictional users, which are for local use only. Three things are not in that file:
   - the recovery code step of the sign-in as `ALTERNATIVE`, and `add-recovery-codes` of `CONFIGURE_TOTP` ([ADR 0053](docs/adr/0053-two-factor-authentication-in-keycloak.md)). Without them, a user who loses the authenticator app is locked out;
   - the realm's mail server ([ADR 0048](docs/adr/0048-email-provider-port-and-resend.md)). Without it, no password email goes out;
   - the theme in `infra/keycloak/themes/app`.
2. **Database and broker for billing**, as `infra/postgres/init/10-service-databases.sh` and `infra/rabbitmq/provision.sh` make them: the database `billing` owned by `billing_migrator`, the runtime role `billing_app` with the script's default privileges (not an owner, no `BYPASSRLS`), and the broker user `billing` with its permissions.
3. **Settings**, from the table below. A service that lacks a required one does not start.
4. **Services**, each with its migrations first: access, entitlement, audit, notification, billing **and every service of your own that hears tenancy's events (all made from the template), rebuilt with the new `@workspace/contracts`**. Then tenancy, then the web app.
   - Why: tenancy now sends the optional fields `grant` in `tenancy.member.added.v1` and `origin` in `tenancy.tenant.provisioned.v1`. An older consumer refuses such an event, which then ends in the dead letters. A service of yours would answer 503 for every new tenant.
   - Access and audit in one step lose the role changes made in between from the audit trail, for good. To keep them, take the three steps of [ADR 0036](docs/adr/0036-role-changes-before-and-after.md).

No migration removes or rewrites data, and none from before Stage 15 has changed. Three of them check an existing table (memberships and provisioning) under a lock that is short unless the table is very large. If a migration gives up after waiting 5 s for a lock, run it again.

| Service      | Required                                                                                                                                         | Optional                                                                                                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| tenancy      | `SERVICE_CLIENT_SECRET` (of the client `tenancy-service`), `RABBITMQ_URL`, `ACCESS_URL`, `ENTITLEMENT_URL`, `NOTIFICATION_URL`, `INVITATION_URL` | `DIRECTORY_CLIENT_SECRET` (of `directory-service`; without it members are listed by ID), `INVITATIONS_PER_DAY`, `OWNER_CONFIRMATION_TIMEOUT_MS`                                                 |
| notification | `SERVICE_CLIENT_SECRET` (of the client `notification-service`, another value than tenancy's); `SMTP_URL` only without `RESEND_API_KEY`           | `RESEND_API_KEY`, `EMAIL_PRODUCT_NAME`, `ACCOUNT_CHANGES_INTERVAL_MS`                                                                                                                           |
| billing      | `DATABASE_URL`, `RABBITMQ_URL`, `OIDC_ISSUER`, `ACCESS_URL`, `WEB_APP_ORIGIN`; for its migrations `MIGRATION_DATABASE_URL`                       | `BILLING_PROVIDER`: `none` (default); `stripe` needs `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `STRIPE_PRICES`; `fake` needs `BILLING_PUBLIC_URL` and `NODE_ENV` `development` or `test` |
| web app      | `BILLING_URL`                                                                                                                                    | none                                                                                                                                                                                            |
| all          | none                                                                                                                                             | `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE`                                                                                                                                            |

### Identity and access (Stages 16, 19, 24, 29, 46, 49)

- `services/access`: roles hold several permissions and can be edited (`PUT /v1/tenants/{id}/roles/{roleId}`, compare-and-set, no escalation; ADR 0023). Deleting a role is compare-and-set too.
- The last-owner race is closed: tenancy reserves a removal at access (`POST /v1/tenants/{id}/removals`) before it deletes the membership (ADR 0031).
- Services call each other as themselves, with Keycloak client credentials (ADR 0034). `@workspace/auth` exports `clientCredentialsTokens`, `callingService`, `requireCallingService` and `callingServiceGuard`. New clients: `tenancy-service`, `notification-service`, `directory-service` and `operator-service`.
- Two-factor authentication with an authenticator app and recovery codes, set up on Keycloak's pages (ADR 0053). Failed sign-ins lock an account after 10 attempts instead of 30.
- Keycloak's login pages and emails take the app's theme, in English and German (ADR 0026, 0048). `pnpm keycloak:theme` generates both.

### Tenants and members (Stages 17, 30, 34, 48)

- Members are invited by email with a single-use link that lives 7 days, and with a role (ADR 0035, 0052). Open invitations count as seats, and a tenant makes at most `INVITATIONS_PER_DAY`.
- **Removed:** adding a member by user ID (`POST /tenants/{id}/members`).
- The members list shows names and email addresses. `tenancy.members.read` now shows them, also through existing roles.
- A signed-in user without a tenant makes one (`POST /tenants`), with the plan `solo` and a welcome email (ADR 0039).

### Billing and plans (Stage 32)

- `services/billing` (new, ADR 0037): subscriptions bought on the payment provider's hosted pages set the tenant's plan. The port `PaymentProvider` has a fake adapter and Stripe. A new database, two roles and a broker user.
- `billing.subscription.changed.v1`; the entitlement service applies it, and has the example plans `solo` and `team`.

### Emails and notifications (Stages 30, 44, 46, 49)

- Every email goes through one provider port in the notification service: Resend with a key, SMTP without (ADR 0048). `@workspace/email-layout` (new) is the one HTML and plain-text layout.
- `pnpm resend:check` tests the emails against the real Resend, with Resend's own test addresses only.
- System emails are queued with their state and retried with backoff; an email the provider refuses is given up at once.
- New emails: invitation, welcome, password reset (sent by Keycloak), and each change of two-factor authentication.

### Audit and operators (Stages 31, 33)

- `access.role.changed.v2` tells what a role was before and after; audit records it instead of version 1, which is still published (ADR 0036).
- `pnpm cli` has operator actions: `tenants list`, `tenant show`, `members list`, `plan show` and `plan change`, next to `tenant create`. Each is recorded in the touched tenant's audit trail (ADR 0038).

### Web app and design (Stages 18, 36 to 43, 45 to 48, 50)

- `packages/ui` holds shadcn/ui's components, themed only from `packages/design-tokens/tokens.json` (ADR 0041). **Theme file:** the colour keys are shadcn's names (`surface` is now `card`, `danger` is `destructive`; new `popover`, `secondary`, `accent`, `success` and `warning`), and `colorDark` holds the dark set.
- **Changed in `@workspace/ui`:** `Select` is `NativeSelect`; `Sidebar` is shadcn/ui's; `SidebarHeading` and `NavLink` are gone. Variants are renamed: `danger` is `destructive`, `primary` is `default`, and the look of `secondary` is now `outline`. `secondary` still exists with another look, so check every use of it.
- A public landing page at `/`; the signed-in home is `/app` (ADR 0042). A sidebar, a header with language, theme and user menus, and a settings area for the tenant and the account (ADR 0050, 0051).
- Dark and light mode, also without JavaScript (ADR 0043, 0046). A language menu that keeps the page and its query (ADR 0044, 0045).
- Results of actions are toasts, with a reason from the problem's `code` (ADR 0049).
- The app and its emails say "workspace" for a tenant; code, APIs and events do not change (ADR 0054).
- `@workspace/web-core`: `ErrorFallback` requires `retryHref`.

### Observability (Stages 20, 21, 27)

- `@workspace/error-reporting` (new): Sentry for the services, the web server and the browser, off without a DSN (ADR 0027). `pnpm sentry:check` sends one test error.
- An optional export of traces, logs and metrics to Grafana Cloud (ADR 0028).
- Locally, every service and the web app carry the project's name as `service.namespace`, so Prometheus's `job` label is `<name>/<service>`: adapt your own dashboards and alerts. A deployment sets it in `OTEL_RESOURCE_ATTRIBUTES`.

### Tooling, CI and releases (Stages 15, 22, 23, 27, 28, 43, 51 to 55)

- `pnpm project:init` takes `--display-name` and renames every spelling of the name; `pnpm copy:drill` fails on an old name left (ADR 0032).
- The service template and the sample take their outside dependencies from pnpm's catalog (ADR 0029).
- Service images build on `node:26.15.1-alpine` and update their Alpine packages in the last stage (ADR 0047).
- Integration tests run four packages at a time, and CI starts one Keycloak at a time (ADR 0033, 0055).
- Working agreements for Claude Code: deleting merged stage branches, and checking the CI run on `main` after every merge (ADR 0014, 0030).
- Claude may create and push a release tag, each one only after the user confirmed that tag on that commit in the chat; the push guard refuses every other command that writes tags (ADR 0014).
- The web app's test of the error pages no longer fails now and then on the first `pnpm verify` of a fresh copy. A copy made earlier takes `apps/web/test/error-boundaries.test.tsx`.

### Stage 14: notifications

- `services/notification` (new, ADR 0021), made from the service template:
  - consumes `entitlement.plan.changed.v1` and `entitlement.limit.reached.v1` (notifications of the tenant), and `tenancy.member.added.v1` and `tenancy.member.removed.v1` (membership by version: a removal ends the member's subscription and refuses a new one until a later `member.added`);
  - kinds and email templates (en, de) are code;
  - email subscriptions at the verified address of the caller's token; `GET /tenants/{id}/notifications`, `GET|PUT|DELETE /tenants/{id}/email-subscription`;
  - delivery state per email (`pending`, `sent`, `failed`), retries with backoff, at most 5 attempts, sent over SMTP (nodemailer; Mailpit locally) with TLS required unless `SMTP_REQUIRE_TLS=false`; `EMAIL_FROM` is required;
  - control-plane data: one database, no placement consumer, no outbox relay.
- `@workspace/auth`: `Principal.email`, only when the token marks it verified.
- `@workspace/contracts`: permission `notification.notifications.read`.
- `@workspace/web-core`: the API client sends PUT.
- `@workspace/testing`: `startTestMailpit`, `readMailpit` and `listMailpit`.
- `apps/web`: a Notifications panel on the tenant page with a switch for the emails; new required configuration `NOTIFICATION_URL`.
- `tooling/scripts`: `web:dev|web:e2e` also start the notification service (port `portBase+405`, emails to Mailpit); `web:e2e` gives the tests the tenants' ids and Mailpit's API; `e2e-operator.ts` changes a plan for them with its own database credentials.

### Stage 13: audit records

- `services/audit` (new, ADR 0020), made from the service template:
  - consumes every foundation event, version 1 (consumer `events`), each checked against its contract; a mismatch goes to the dead-letter queue;
  - `audit_records`, append-only: the migration revokes `UPDATE`, `DELETE` and `TRUNCATE` from the app role, and triggers refuse them for every role;
  - `GET /tenants/{id}/audit-records?limit=&cursor=` (newest first, opaque cursor);
  - control-plane data: one database, no placement consumer, no outbox relay.
- `@workspace/contracts`: permission `audit.records.read` (the generated `audit.notes.*` are gone).
- `apps/web`: an Activity panel on the tenant page; new required configuration `AUDIT_URL`; next-intl's time zone is `UTC`.
- `tooling/scripts`: `web:dev|web:e2e` also start the audit service (port `portBase+404`).

### Stage 12: entitlement and metering

- `services/entitlement` (new, ADR 0019), made from the service template:
  - the plan catalog in code (`src/domain/catalog.ts`): example plans `free` (default), `standard`, `enterprise`, features, and meters `members` (gauge) and `api-calls` (monthly);
  - `GET /tenants/{id}/entitlements`, `GET /tenants/{id}/features/{feature}`, `POST /tenants/{id}/usage/{meter}` (all or nothing, 409 past the limit);
  - the operator CLI `node src/cli.ts plan assign --tenant <id> --plan <key>`; no HTTP operation changes a plan;
  - the members gauge from `tenancy.member.added.v1` and `tenancy.member.removed.v1` (consumer `tenancy-members`, versions applied forwards only);
  - events `entitlement.plan.changed.v1` and `entitlement.limit.reached.v1`;
  - control-plane data: one database for every tenant, no placement consumer and no silo databases.
- `@workspace/contracts`: `entitlement-v1.ts` (`ENTITLEMENT_EVENTS`, `ENTITLEMENT_KEY`, payload schemas); permissions `entitlement.entitlements.read` and `entitlement.usage.record`.
- `apps/web`: a plan panel on the tenant page; new required configuration `ENTITLEMENT_URL`.
- `tooling/scripts`: `web:dev|web:e2e` also start the entitlement service (port `portBase+403`).

### Stage 11: CI/CD, releases and secret sources

- Changesets (`pnpm changeset`) versions every workspace package at one version (`fixed`), with package changelogs; nothing is published to a registry. The first version is 1.0.0 (ADR 0018; amends ADR 0003).
- `tooling/scripts`:
  - `images:scan` builds every `services/*` image, writes a CycloneDX SBOM and a Trivy report per image to `.tmp/images`, and fails on a CRITICAL vulnerability with a fix; HIGH and unfixed CRITICAL are reported;
  - `images:selftest` proves the gate fails on a fixture SBOM;
  - `images:push` and `release:check-tag` for the release workflow;
  - Trivy 0.77.0 runs from a digest-pinned, signature-checked GHCR image;
  - `check:secret-sources` (in `verify`): secret keys in `.env.example` are generated, Compose takes secrets from `.env` only, workflows use no secret but `GITHUB_TOKEN`, no secret files are tracked;
  - `check:workflows` refuses write permissions at the top level, `write-all`, writes other than `contents` and `packages`, writes outside workflows started by tag pushes only, and YAML merge keys;
  - the service template's `package.json` takes the workspace version (`__version__`); `check:template` ignores the changelog Changesets writes;
  - `copy:drill` bumps the version in the renamed copy and checks the release tag.
- CI: job "Container images" (selftest, scan, SBOMs kept for 7 days).
- `.github/workflows/release.yml`: on a `v*.*.*` tag on `main`, checks the tag against the versions, scans, pushes `ghcr.io/<owner>/<project>-<service>:<version>` (`packages: write` in that job only), then creates the GitHub release with the SBOMs and reports (`contents: write` in that job only).

### Stage 10: observability end to end

- `@workspace/telemetry` (ADR 0017):
  - `./web` (`startWebTelemetry`, `shutdownWebTelemetry`) for Next.js; it ignores the browser's `traceparent` unless `WEB_TRUST_INCOMING_TRACE=true`;
  - the trace pipeline moved to `pipeline.ts`;
  - W3C trace context only (no baggage), and every trace recorded whatever the caller's sampled flag (`tracePropagator`, `traceSampler`, `edgePropagator`);
  - span names keep no URL or query string;
  - resource detectors limited to service, instance and environment (no host, process owner or command line).
- `@workspace/http`: `bindRequestTenant`; `registerOperations` binds a `tenantId` path parameter, so request logs carry `tenantId` and spans `tenant.id`. `TENANT_PARAM` moved here from `@workspace/authz` (re-exported there). `RequestContext` has no tenant field.
- `@workspace/authz`: `processAccessEvent`; the decision-cache listener traces each access event as a consumer span, with `tenant.id`.
- tenancy service: `GET /tenants/{slug}` binds the resolved tenant to its request log.
- `@workspace/messaging`: exports `traceHeaders` and `restoreTraceContext`.
- `@workspace/web-core`: the API client sends `DELETE`.
- `apps/web`: OpenTelemetry (`src/instrumentation.ts`); role deletion (`DELETE /api/tenants/{slug}/roles/{id}`, Origin-checked) with a button in the roles panel.
- `infra/`:
  - Grafana dashboard "Services overview" and alert rules "Dead letters waiting" and "Server errors above 5 %", provisioned from files;
  - Prometheus scrapes RabbitMQ's per-queue depth, without the decision-cache queues;
  - the sample's database and broker user (marked blocks in `.env.example` and `infra/compose.yaml`).
- `tooling/scripts`:
  - `web:dev|web:e2e` start the services with telemetry (metrics every 15 s) and also start the sample (port `portBase+402`); the migrator's connection string goes to the migration step only;
  - `web:e2e` passes Grafana's local login to the tests, not to the web app;
  - `infra:logs --full [service ...]` prints every line of the named containers;
  - `infra:test` checks that a log record sent to the collector reaches Loki;
  - `project:remove-sample` deletes the sample blocks (`#` and `//` comments), also in `ports.ts`, `local-services.ts` and the observability test; `copy:drill` checks that none is left.
- CI: the "Local infrastructure" job frees disk space before `infra:up` (Loki refuses writes above 90 % disk usage) and prints disk usage and full Loki, Tempo and collector logs on failure.
- After pulling: `pnpm env:init`, `pnpm infra:up`, `pnpm infra:provision`.

### Stage 9: frontend foundation

- `packages/design-tokens` (new, ADR 0016): `tokens.json`, the single theme file, parsed with Zod; `themeCss()` writes Tailwind v4's `@theme` block, which removes Tailwind's defaults.
- `packages/ui` (new): shadcn/ui-style components on token classes only; browser tests for the theme swap and axe (`pnpm ui:test`, CI job `ui`).
- `packages/web-core` (new): Zod-parsed API client, TanStack Query client, locale helpers for next-intl, tenant switcher, query provider, error fallback.
- `tooling/eslint-config`: the rule `theme/no-literal-styles` and `themeConfig()`.
- `apps/web`:
  - Tailwind with the generated theme, next-intl (`en`, `de`, from Accept-Language), TanStack Query;
  - tenant pages `/t/{slug}` (membership checked by the tenancy service; others are 404) with the tenant switcher and the tenant's roles;
  - JSON routes `/api/tenants/{slug}/roles` that require our Origin and a JSON body of at most 16 KiB;
  - a nonce-based Content-Security-Policy and security headers;
  - new required configuration `TENANCY_URL` and `ACCESS_URL`;
  - `src/server/tenant-data.ts` is the second module pages may import.
- `tooling/scripts`: `web:dev|start|e2e` start the tenancy and access services locally (ports `portBase+400/401`); `web:e2e` provisions fictional tenants through the provisioning CLI.
- `pnpm-workspace.yaml`: the install scripts of `@swc/core` and `@parcel/watcher` (next-intl's extractor) are denied.

### Stage 8: tenant provisioning

- `services/tenancy` (ADR 0015):
  - `src/cli.ts`, the provisioning CLI, which runs the saga `register` → `databases` (silo only) → `owner` → `activate`. A failure is undone in reverse and the tenant marked `failed`. Running again returns, resumes or retries; another request for the slug is a conflict; an advisory lock refuses a concurrent run. Exit codes 0, 1, 2; the result is one JSON line on stdout;
  - migrations: the messaging tables, `tenants.status`, `provisioning_sagas`, and a read-only lookup by slug behind `app.provisioning`;
  - events `tenancy.member.added.v1`, `tenancy.member.removed.v1` and `tenancy.tenant.provisioned.v1` through its outbox, relayed by the CLI;
  - `GET /me/tenants` and `GET /tenants/{tenantSlug}` show only active tenants.
- `services/access`: consumes `tenancy.member.added.v1` (gives the named system role, once) and `tenancy.member.removed.v1` (removes all of the subject's assignments), and answers each `member.added` it applies with `access.membership.applied.v1`. Membership events carry a `version`; access keeps the last one per tenant and subject (`membership_versions`) and ignores older events, so out-of-order delivery cannot undo a later change. The service now starts a consumer, so it needs the broker's `access` user to declare its queues.
- `@workspace/contracts`: `tenancy-v1.ts` (event types, payloads, `PLACEMENTS`) and `access.membership.applied.v1`.
- `@workspace/db`: silo databases (`createSiloDatabase`, `dropSiloDatabase`, `listSiloDatabases`, `siloDatabaseName`, `withDatabase`). The migrator's guard accepts a silo database of its own service.
- `@workspace/tenancy` (new): the placement read model and its consumer, the tenant-aware connection factory `tenantPools` (pool or silo, with a row-level security check per silo database) and `migrateServiceAndSilos`.
- Service template and `examples/sample`: the `tenant_placements` migration, a placement consumer, repositories on `tenantPools`, an outbox relay per silo database (every silo opened at start-up), 503 for a tenant the service has not heard of, and a migration step that migrates the silo databases too. The notes list now maps errors to problems like the other operations. `tenancy` is a reserved service name.
- `pnpm cli`: runs the provisioning CLI against the local infrastructure, after the tenancy migrations. It passes the tenant-data services the local infrastructure provisions as silo services.

### Stage 7: access

- `services/access` (ADR 0013):
  - roles per tenant and assignments with a scope (the tenant, or one resource), under row-level security. A composite foreign key keeps an assignment from naming another tenant's role;
  - the decision API `POST /v1/tenants/{tenantId}/decisions`, which answers for the caller's own token. Deny by default;
  - no escalation: giving or taking away a role, and creating or deleting one, needs every permission of that role. The tenant's last owner cannot be removed;
  - roles that name a permission the catalog dropped are listed as flagged (`unknownPermissions`);
  - events `access.assignments.changed.v1` and `access.role.changed.v1` through its outbox.
- `@workspace/contracts`: the permission catalog (`PERMISSIONS`, with a block per generated service), the system role `owner`, and the access service's v1 contract (decision request and response, event types and payloads).
- `@workspace/authz`:
  - `authorizeOperations` for `registerOperations`. Every operation must declare a catalog permission and live under `/tenants/:tenantId`, or the service refuses to start. Requests are checked after parsing and before the handler: 403 when denied, 503 when the access service gives no answer;
  - `createAccessClient`, a decision cache with a 30-second time to live, and `accessUrl`, the schema of `ACCESS_URL`;
  - `startDecisionCacheInvalidation`, which forgets cached decisions on the access service's events (one exclusive queue per instance; only events published by the `access` broker user).
- `@workspace/http`: operations may declare `permission` and `resource`; `registerOperations` takes an `authorize` option and refuses declared permissions without it. OpenAPI shows `x-permission`, bearer security and 401, 403 and 503. `authenticated: true` documents a token-only operation.
- `@workspace/auth`: `issuerUrl`, the configuration schema of `OIDC_ISSUER`, moved from the tenancy service.
- Service template and `examples/sample`: authentication and a permission on every operation (`<service>.notes.read`, `<service>.notes.write`; reading one note may be allowed for that note alone). New variables `OIDC_ISSUER`, `TOKEN_AUDIENCE` and `ACCESS_URL`. The "do not expose a generated service" warning is gone. The image test checks 401 and publishes through the outbox directly.
- `pnpm service:new` adds the new service's permission block to the catalog; `pnpm project:remove-sample` removes the sample's. `authz` and `contracts` are now reserved service names.
- Workflow (ADR 0014): Claude may open a stage branch's pull request into `main` and squash-merge it once every CI job passed, every reviewer ran to completion and no critical or high finding is open. The PreToolUse hook and `.claude/settings.json` allow only the exact `gh pr create`, `gh pr checks` and `gh pr merge` forms. `docs/stage-log.md` records each stage.

### Stage 6: messaging

- `@workspace/messaging` (ADR 0012) has:
  - an event envelope, validated with Zod. Types are named `<service>.<entity>.<fact>.v<N>`, and each event has one tenant and a correlation id;
  - `enqueueEvent`, which writes an event into a transactional outbox;
  - `startOutboxRelay`, which publishes in `SKIP LOCKED` batches with publisher confirms and backs off while the broker is down. It parks rows it can never publish, so they cannot block the outbox;
  - `startConsumer`, with an inbox per consumer: an event's database effects commit once, in its tenant's transaction. Retries go through a delay queue, counted by an `x-attempt` header, and end in a dead-letter queue. Consumers accept an event only from the service its type names, as validated by the broker (`user_id`), and refuse an event that another service's queue dead-lettered back into `events`.

  Trace context travels with the event, so one trace runs from the request through the publish to every consumer. Consumer logs carry `tenantId` and `correlationId`.

- RabbitMQ: the `events` topic exchange and one user per service, provisioned by `infra/rabbitmq/provision.sh` after every `pnpm infra:up` and with `pnpm infra:provision`.
  - A service user may publish only its own event types (topic permissions) and use only its own queues. The default exchange is not granted.
  - The script refuses a service named like the broker's administrator or guest. `pnpm verify` checks that both provisioning scripts and compose list the same services.
  - New keys `RABBITMQ_<SERVICE>_PASSWORD` in `.env`: run `pnpm env:init`, then `pnpm infra:up`.
- Service template and `examples/sample` get:
  - the messaging migration (outbox and inbox under row-level security);
  - `RABBITMQ_URL` and the relay in `main.ts`;
  - `<service>.note.created.v1`, written with the note in one transaction. The request id becomes the correlation id.

  A generated service needs its own broker user: `service:new` prints the steps, and tests provision it with `EXTRA_SERVICES`. `auth`, `messaging`, `guest` and `admin` are now reserved service names.

- `@workspace/db`: `withTransaction` throws `TransactionRolledBackError` when `COMMIT` rolled back because the work swallowed a failed statement.
- CI: the integration tests run in two jobs, Keycloak suites (`packages/auth`, `apps/web`) and services (all other packages), so that Keycloak starts within its time limit on a 2-vCPU runner. The Keycloak suites' start-up hook gets 300 s, and the messaging test files run one after another.
- `@workspace/testing`: `startTestRabbitMq({ extraServices, network })`, provisioned by the same script as the local stack.
- ADR 0012.

### Stage 5: tenancy and row-level security

- `@workspace/db`: `withTenantTransaction` (first statement `set_config('app.tenant_id', $1, true)`), `withSettingsTransaction` for other `app.*` settings, `rowSecurityProblems`, the startup check `rowSecurityHoldsAtStartup` and the readiness check `rowSecurityReadiness`. A service refuses to start, and is not ready while it runs, when its runtime role is (or is a member of) a superuser or `BYPASSRLS` role, owns a relation, may `TRUNCATE` a table, can read a materialized view, or when any table lacks `ENABLE` and `FORCE` row-level security (ADR 0010).
- Service template and `examples/sample`: `notes` carries `tenant_id` leading its primary key and index, row-level security `ENABLE` and `FORCE` with a `NULLIF(current_setting('app.tenant_id', true), '')::uuid` policy, a repository that runs every query in a tenant-scoped transaction, and routes under `/tenants/{tenantId}/notes`. The creating migration changed in place: reset a local database that ran the old one (`pnpm infra:reset --yes`). Still no authentication or membership check in the template (Stage 7); do not expose a generated service.
- `services/tenancy`: tenant registry (slug, name, pool or silo placement) and many-to-many memberships under row-level security; `GET /me/tenants` and `GET /tenants/{tenantSlug}` behind `requireAuthentication`; 403 for a non-member and for an unknown slug alike.
- Data backfills under `FORCE`: `NO FORCE` / `FORCE` around the backfill inside its migration (ADR 0011). `assertSqlMigrations` refuses a `NO FORCE` without a later `FORCE` (and `DISABLE` without `ENABLE`) on the same table; tests show that a naive backfill updates nothing and the prescribed one updates every tenant.
- `pnpm project:remove-sample`; the copy drill removes the samples before it verifies. After `project:init`, run `pnpm format` (new names change line widths); the README and the copy drill do.
- `@workspace/testing`: `startTestPostgres({ extraServices })` skips services infra/ provisions already, so generated platform services can name themselves; repeated names get their own error.
- ADRs 0010 and 0011.

### Stage 4: authentication (and Redis)

- Redis 8.6 as a foundation component (ADR 0008): Compose service pinned by digest, 127.0.0.1 only, unprivileged, AOF. ACL users `admin` and `web`; `web` is limited to keys `<name>:web:*` and an allow-list of commands. `maxmemory` with `noeviction`; single node only. Port `portBase + 379`; passwords in `.env.example`. Covered by `infra:test`, `check:names` (key permissions per user) and `@workspace/testing` `startTestRedis()`.
- `@workspace/auth`: access token verifier (RS256 only, issuer, audience, expiry, `typ: Bearer`) and Express middleware `requireAuthentication` (401 for bad tokens, 503 when the issuer's keys are unavailable); integration tests against a real Keycloak (ADR 0009).
- `apps/web` (Next.js 16): backend-for-frontend with login (code flow, PKCE, confidential client `web`), server-side sessions in Redis encrypted with AES-256-GCM, cookie `__Host-<name>-session` (HttpOnly, Secure, SameSite=Lax), refresh under a Redis lock with fenced writes, logout and revocation that take effect at once. Pages get the user, never tokens (dependency rule `pages-get-no-tokens`). `pnpm web:dev|web:start|web:e2e`; Playwright test of login and logout, also in the CI `infra` job.
- Keycloak realm: client `web` (redirect URIs from `WEB_PORT`, audience `api`), refresh token rotation (`revokeRefreshToken`). An existing local Keycloak picks this up after `pnpm infra:reset --yes`.
- `@workspace/testing`: `startTestKeycloak()` (realm of `infra/`, code-flow `login` and `authorize` helpers) and `startTestRedis()`.
- `pnpm infra:down` and `infra:reset` work before `env:init` has added new keys.
- ADRs 0008 and 0009.

### Stage 3: service template

- `tooling/service-template` and `pnpm service:new <name> [--example]`. `examples/sample` is the template rendered for `sample`; `pnpm check:template` keeps them equal.
- Clean-architecture layers per service, enforced by dependency-cruiser (`pnpm check:deps`, `.dependency-cruiser.mjs`).
- `@workspace/http`: `buildOpenApiDocument` and `registerOperations` (OpenAPI 3.1 from Zod 4; handlers get input parsed with the published schemas; each service commits `openapi.json`, checked by a test), `startServer` (timeouts enforced within 1 s, graceful shutdown), `parseParams`.
- Service image: `turbo prune --docker`, production dependencies only, workspace symlinks kept, no development-only packages or package managers, non-root, digest-pinned base, root `.dockerignore` allowlist; smoke-tested in `pnpm test:integration`.
- `pnpm check:workflows` also checks that every Dockerfile's base images are pinned by digest.
- `@workspace/testing`: `startTestPostgres({ extraServices, network })`; provisioning script accepts `EXTRA_SERVICES` (reserved and repeated names refused).
- The template has no authentication, authorization or tenant isolation yet (later stages; docs/adr/0007).
- Copy drill also generates a service. CLAUDE.md: no GitHub branch protection (GitHub Free), so the local push guard is the only one.
- ADR 0007.

### Stage 2: backend core packages

- `@workspace/config` (Zod environment parsing, exit on invalid configuration), `@workspace/logger` (Pino with redaction of secrets and personal data), `@workspace/telemetry` (OpenTelemetry preload: traces, metrics, logs over OTLP; spans redacted like logs), `@workspace/http` (Express 5: request ids, strict bodies, problem+json, health), `@workspace/db` (pool, transactions, forward-only SQL migrations, one transaction each, that only run as the migrator role), `@workspace/testing` (Testcontainers PostgreSQL provisioned like `infra/`).
- `pnpm test:integration`; CI job `integration`.
- Dependency install scripts denied explicitly (`allowBuilds`).
- Turborepo `transit` task: lint, typecheck and test caches follow dependencies' source.
- Claude may push the current stage branch (never `main`, never forced, never merges): the PreToolUse hook allows only `git push [-u] origin stage/<name>` and refuses `gh pr merge`; deny rules in `.claude/settings.json` are a second net.
- ADR 0006.

### Stage 1: local infrastructure

- Docker Compose stack (`infra/`): PostgreSQL 18 (database per service, migrator and app roles), RabbitMQ 4.4, Keycloak 26.8 (realm as code, local test client and fictional users), Mailpit, OpenTelemetry Collector, Prometheus, Loki, Tempo, Grafana. Images pinned by digest; ports on 127.0.0.1 only.
- `project.config.json` gains `portBase`; `project:init --port-base`; renames files containing the project name; `check:names` checks the realm.
- `pnpm env:init` (generated local secrets), `pnpm infra:*`, `pnpm infra:test` (integration tests); CI job `infra`.
- ADR 0005.

### Stage 0: repository and working setup

- pnpm workspaces, Turborepo, TypeScript 6.0 strict, ESLint, Prettier, Vitest.
- `project.config.json`, `pnpm project:init`, `pnpm check:names`, `pnpm copy:drill`.
- Claude Code: CLAUDE.md, rules, hooks (protect secret files, format and lint on edit, verify on stop), read-only reviewer agents.
- CI: verify, dependency audit, gitleaks secret scan with self-test, copy drill; workflow pinning check.
- ADRs 0001–0004.
