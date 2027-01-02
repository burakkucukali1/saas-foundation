# notification service

The notification service tells a tenant's members what concerns the whole tenant, on the tenant page and by email to those who ask (docs/adr/0021). It is also the central email service for the platform's own emails (docs/adr/0048). It was made from `tooling/service-template` with `pnpm service:new notification` (docs/adr/0007).

## What it listens to

| Event                           | Publisher   | Effect                                                     |
| ------------------------------- | ----------- | ---------------------------------------------------------- |
| `entitlement.plan.changed.v1`   | entitlement | a `plan-changed` notification, emailed to subscribers      |
| `entitlement.limit.reached.v1`  | entitlement | a `limit-reached` notification, emailed to subscribers     |
| `tenancy.member.added.v1`       | tenancy     | the membership version is recorded                         |
| `tenancy.member.removed.v1`     | tenancy     | the member's email subscription ends (by version)          |
| `access.assignments.changed.v1` | access      | that person's subscription ends if they may no longer read |
| `access.role.changed.v1`        | access      | the same for every subscriber of the tenant                |

- Two consumers: `notification.events`, and `notification.access-changes` for access's events, which ask the access service and so wait for it longer. Each event is parsed with its contract (`@workspace/contracts`). One that does not match goes to the consumer's `.dlq`.
- An event is handled once, however often it is delivered: the inbox and the key `(tenant_id, id)` of `notifications` each see to that.
- Kinds and their email texts (en, de, tr) are code: `src/domain/notification.ts` and `src/domain/templates.ts`. A new kind needs its texts in every language, and the type checks it.

## Email

- Every email goes through the port `EmailSender` (docs/adr/0048): Resend when `RESEND_API_KEY` is set, SMTP otherwise. `emailProvider` in `src/config.ts` is the one place that decides. Another provider is a new adapter and a case in `src/infrastructure/email-provider.ts`.
- All share the layout of `@workspace/email-layout`, as HTML and plain text, in the recipient's language.
- System emails (`src/domain/system-email.ts`): `welcome`, `two-factor-enabled`, `two-factor-disabled`, `recovery-codes-regenerated`. They are queued in `system_emails`; the address is deleted once the email is sent.
- The last three tell a user about a change of their two-factor authentication (docs/adr/0053). `src/presentation/jobs/security-notices.ts` reads the changes from Keycloak's events every `ACCOUNT_CHANGES_INTERVAL_MS` and queues one email per event, with the event's ID. After a start it reads back 7 days, so keep the rows of `system_emails` at least that long.
- Keycloak sends the password reset itself, through the same provider and layout. This service asks it to (docs/adr/0050), at most once a minute and five times in 24 hours per user, and records the state in `system_emails` with the user's ID, no address and no link.
- A member subscribes in the tenant's settings; a member whose removal is recorded is refused (403) until a later `member.added`. The address is the verified one of their access token (`email_verified`), never a value of the request.
- After an access event the service asks the access service who may still read (docs/adr/0069), as the client `notifier-service`. Without an answer the event is tried again every 30 seconds for an hour.
- Every notification email carries a signed link that ends the subscription without a sign-in, in its text and in the headers for the mail client's one click (RFC 8058). It works for 90 days after the notification. System emails have none.
- Queued emails are sent by a dispatcher per queue (`src/presentation/jobs/email-dispatcher.ts`, every `EMAIL_DISPATCH_INTERVAL_MS`):
  - each one in its own transaction, locked while it is sent, so replicas never send it twice at once;
  - a failed one is tried again after 30 s, then twice as long each time, or later if the provider asks;
  - after 5 attempts (`exhausted`), or at once when the provider refuses the email (`permanent`), it is `failed`, and it is kept with its error kind.
- Delivery is at least once. Resend drops a repeated email by its idempotency key, unless its text changed since (docs/adr/0070); SMTP cannot.
- Logs carry counts and error kinds only, never an address or an email's text.
- Locally the mail server is Mailpit (`infra/compose.yaml`); open its UI to read the emails.

## API

| Operation                                       | Permission                        |
| ----------------------------------------------- | --------------------------------- |
| `GET /tenants/{tenantId}/notifications?limit=`  | `notification.notifications.read` |
| `GET /tenants/{tenantId}/email-subscription`    | `notification.notifications.read` |
| `PUT /tenants/{tenantId}/email-subscription`    | `notification.notifications.read` |
| `DELETE /tenants/{tenantId}/email-subscription` | `notification.notifications.read` |

- Notifications come newest first. `limit` is 1–50 (default 20).
- `PUT` takes `{ locale: 'en' | 'de' | 'tr', tenantName }` and answers the subscription. It answers 422 for a caller without a verified address.
- `DELETE` answers 204, also when there was no subscription, and drops the emails not sent yet.
- There is no operation that writes a notification.
- Deny by default (docs/adr/0013): every route but `/health/*` requires an access token, and the access service decides on the permission in the tenant of the path, except the user, service and link operations below.

| User operation                   | Caller                       |
| -------------------------------- | ---------------------------- |
| `POST /me/password-reset-emails` | a signed-in user, for itself |

- It takes `{ locale: 'en' | 'de' | 'tr' }` and answers 204 once Keycloak took the request; 422 without a verified address; 429 when the user asks again within a minute, or for a sixth time in 24 hours (code `daily-limit`); 503 when Keycloak did not send it; 403 for a service's token.
- The user is the token's, so nobody can have an email sent to someone else.

| Service operation                            | Caller                                 |
| -------------------------------------------- | -------------------------------------- |
| `POST /tenants/{tenantId}/invitation-emails` | the tenancy service's own token (0034) |
| `POST /tenants/{tenantId}/welcome-emails`    | the tenancy service's own token (0034) |

- It sends one invitation email (docs/adr/0035) while the caller waits: `{ to, locale, tenantName, acceptUrl, expiresAt }`. It answers 204 once the provider took it, 503 when it did not after up to three tries, none started later than ten seconds after the first, and 403 for any other token, a user's included.
- It is never queued: the link holds the invitation's secret, which stays only in the email. `system_emails` records its state, without the address or the link. Logs carry the tenant and the error kind only.
- The welcome email (docs/adr/0039) goes to the owner of a tenant they made for themselves: `{ to, locale, tenantName }`, without a link. It is queued, so the answer is 204 at once.

| Link operation       | Caller                                       |
| -------------------- | -------------------------------------------- |
| `POST /unsubscribes` | whoever has the link of a notification email |

- It takes `{ token }` and no access token, and answers 204, also when the subscription is gone already; 422 for a token that is expired or not ours.

## Tenant data

- Control-plane data: one database for every tenant, pool or silo. There is no placement consumer and no silo database.
- `notifications`, `email_subscriptions` and `email_deliveries` have `tenant_id` leading their keys, and `ENABLE` and `FORCE ROW LEVEL SECURITY` with the tenant policy.
- `system_emails` belongs to no tenant: only a transaction with `app.system_emails` set and no tenant can read or write it.
- The dispatcher reads due deliveries of all tenants only in a transaction that sets `app.email_dispatcher`; that setting may read deliveries and change nothing.
- The service refuses to start, and is not ready, if its runtime role could read past row-level security (`@workspace/db`).

## Layers

Dependencies point inward only; `pnpm check:deps` enforces it.

| Folder               | Holds                                                                                                                                                                                                                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain`         | Notification kinds, retries, email texts                                                                                                                                                                                                                               |
| `src/application`    | Use cases and `dispatchDue`; ports `NotificationInbox`, `NotificationStore`, `DeliveryQueue`, `EmailSender`, `PasswordResetSender`, `PasswordResetLog`, `AccountChanges`, `AccountContacts`, `SecurityNoticeLog`, `ReadersAmong`, `UnsubscribeTokens`, `Subscriptions` |
| `src/infrastructure` | The PostgreSQL adapters, the Resend sender, the SMTP sender (nodemailer), Keycloak's admin API, the question to the access service and the signed links                                                                                                                |
| `src/presentation`   | HTTP operations and handlers, the event handlers, the loops of the dispatchers and the security notices                                                                                                                                                                |
| `src/main.ts`        | Composition root: configuration, consumer, dispatcher, server                                                                                                                                                                                                          |

## Commands

- `pnpm --filter @workspace/notification-service test` — unit tests (in-memory adapters)
- `pnpm --filter @workspace/notification-service test:integration` — PostgreSQL adapters, SMTP against Mailpit, and the built image (Docker)
- `pnpm --filter @workspace/notification-service openapi` — regenerate `openapi.json` after changing `src/presentation/http/operations.ts`
- `docker build -f services/notification/Dockerfile .` — the image, from the repository root

## Running

The image runs the service by default; the migration step uses the same image with `node src/migrate.ts`.

| Variable                      | Used by   | Value                                                                                                     |
| ----------------------------- | --------- | --------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                | service   | `postgres://notification_app:<password>@<host>:5432/notification`                                         |
| `MIGRATION_DATABASE_URL`      | migration | `postgres://notification_migrator:<password>@<host>:5432/notification`                                    |
| `PORT`, `HOST`                | service   | `3000`, `0.0.0.0` by default                                                                              |
| `LOG_LEVEL`                   | both      | `info` by default                                                                                         |
| `RABBITMQ_URL`                | service   | `amqp://notification:<password>@<host>:5672` (broker user)                                                |
| `OIDC_ISSUER`                 | service   | `<keycloak>/realms/<realm>`, as in the tokens                                                             |
| `TOKEN_AUDIENCE`              | service   | `api` by default                                                                                          |
| `ACCESS_URL`                  | service   | the access service, such as `http://access:3000`                                                          |
| `SERVICE_CLIENT_SECRET`       | service   | the secret of the Keycloak client `notification-service` (docs/adr/0050, 0053)                            |
| `NOTIFIER_CLIENT_SECRET`      | service   | the secret of the Keycloak client `notifier-service` (docs/adr/0069)                                      |
| `UNSUBSCRIBE_SECRET`          | service   | signs the unsubscribe links, at least 32 characters; a new value ends the links already sent              |
| `WEB_APP_ORIGIN`              | service   | the web app, where those links lead, such as `https://app.example.com`                                    |
| `RESEND_API_KEY`              | service   | a secret; set, every email goes through Resend                                                            |
| `SMTP_URL`                    | service   | required without `RESEND_API_KEY`: `smtp://<host>:<port>` or `smtps://…`; a login in it makes it a secret |
| `SMTP_REQUIRE_TLS`            | service   | `true` by default; `false` only for a local server without TLS                                            |
| `EMAIL_FROM`                  | service   | the sender address, required; at Resend, of a verified domain                                             |
| `EMAIL_PRODUCT_NAME`          | service   | the name in every email, the project's display name by default                                            |
| `EMAIL_DISPATCH_INTERVAL_MS`  | service   | the pause between dispatcher rounds, `2000` by default                                                    |
| `ACCOUNT_CHANGES_INTERVAL_MS` | service   | the pause between two looks at Keycloak's account changes, `10000` by default                             |
| `OTEL_*`                      | service   | standard OpenTelemetry variables (docs/adr/0006)                                                          |

The database, both roles and the broker user come from `infra/postgres/init/` and `infra/rabbitmq/provision.sh`, which list `notification`. `pnpm web:dev|web:e2e` start the service locally on port `portBase+405`, sending to the local Mailpit (`SMTP_REQUIRE_TLS=false`), or through Resend when `.env` holds its key and sender.
