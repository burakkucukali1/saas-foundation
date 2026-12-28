# notification service

The notification service tells a tenant's members what concerns the whole tenant, on the tenant page and by email to those who ask (docs/adr/0021). It was made from `tooling/service-template` with `pnpm service:new notification` (docs/adr/0007).

## What it listens to

| Event                          | Publisher   | Effect                                                 |
| ------------------------------ | ----------- | ------------------------------------------------------ |
| `entitlement.plan.changed.v1`  | entitlement | a `plan-changed` notification, emailed to subscribers  |
| `entitlement.limit.reached.v1` | entitlement | a `limit-reached` notification, emailed to subscribers |
| `tenancy.member.added.v1`      | tenancy     | the membership version is recorded                     |
| `tenancy.member.removed.v1`    | tenancy     | the member's email subscription ends (by version)      |

- One consumer, `notification.events`. Each event is parsed with its contract (`@workspace/contracts`). One that does not match goes to `notification.events.dlq`.
- An event is handled once, however often it is delivered: the inbox and the key `(tenant_id, id)` of `notifications` each see to that.
- Kinds and their email texts (en, de) are code: `src/domain/notification.ts` and `src/domain/templates.ts`. A new kind needs its texts in every language, and the type checks it.

## Email

- A member subscribes on the tenant page; a member whose removal is recorded is refused (403) until a later `member.added`. The address is the verified one of their access token (`email_verified`), never a value of the request.
- Queued emails are sent by the dispatcher (`src/presentation/jobs/email-dispatcher.ts`, every `EMAIL_DISPATCH_INTERVAL_MS`):
  - each one in its tenant's transaction, locked while it is sent, so replicas never send it twice at once;
  - a failed one is tried again after 30 s, then twice as long each time;
  - after 5 attempts it is `failed`, and it is kept.
- Delivery is at least once.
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
- `PUT` takes `{ locale: 'en' | 'de', tenantName }` and answers the subscription. It answers 422 for a caller without a verified address.
- `DELETE` answers 204, also when there was no subscription, and drops the emails not sent yet.
- There is no operation that writes a notification.
- Deny by default (docs/adr/0013): every route but `/health/*` requires an access token, and the access service decides on the permission in the tenant of the path, except the service operation below.

| Service operation                            | Caller                                 |
| -------------------------------------------- | -------------------------------------- |
| `POST /tenants/{tenantId}/invitation-emails` | the tenancy service's own token (0034) |
| `POST /tenants/{tenantId}/welcome-emails`    | the tenancy service's own token (0034) |

- It sends one invitation email (docs/adr/0035) while the caller waits: `{ to, locale, tenantName, acceptUrl, expiresAt }`. It answers 204 once the mail server took it, 503 when it did not, and 403 for any other token, a user's included.
- Nothing of it is stored or queued: the link holds the invitation's secret, which stays only in the email. Logs carry the tenant and the error kind only.
- The welcome email (docs/adr/0039) works the same way: `{ to, locale, tenantName }`, plain text without a link, sent to the owner of a tenant they made for themselves.

## Tenant data

- Control-plane data: one database for every tenant, pool or silo. There is no placement consumer and no silo database.
- `notifications`, `email_subscriptions` and `email_deliveries` have `tenant_id` leading their keys, and `ENABLE` and `FORCE ROW LEVEL SECURITY` with the tenant policy.
- The dispatcher reads due deliveries of all tenants only in a transaction that sets `app.email_dispatcher`; that setting may read deliveries and change nothing.
- The service refuses to start, and is not ready, if its runtime role could read past row-level security (`@workspace/db`).

## Layers

Dependencies point inward only; `pnpm check:deps` enforces it.

| Folder               | Holds                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------- |
| `src/domain`         | Notification kinds, retries, email templates                                                                |
| `src/application`    | Use cases and `dispatchDue`; ports `NotificationInbox`, `NotificationStore`, `DeliveryQueue`, `EmailSender` |
| `src/infrastructure` | The PostgreSQL adapters and the SMTP sender (nodemailer)                                                    |
| `src/presentation`   | HTTP operations and handlers, the event handlers, the dispatcher loop                                       |
| `src/main.ts`        | Composition root: configuration, consumer, dispatcher, server                                               |

## Commands

- `pnpm --filter @workspace/notification-service test` — unit tests (in-memory adapters)
- `pnpm --filter @workspace/notification-service test:integration` — PostgreSQL adapters, SMTP against Mailpit, and the built image (Docker)
- `pnpm --filter @workspace/notification-service openapi` — regenerate `openapi.json` after changing `src/presentation/http/operations.ts`
- `docker build -f services/notification/Dockerfile .` — the image, from the repository root

## Running

The image runs the service by default; the migration step uses the same image with `node src/migrate.ts`.

| Variable                     | Used by   | Value                                                                  |
| ---------------------------- | --------- | ---------------------------------------------------------------------- |
| `DATABASE_URL`               | service   | `postgres://notification_app:<password>@<host>:5432/notification`      |
| `MIGRATION_DATABASE_URL`     | migration | `postgres://notification_migrator:<password>@<host>:5432/notification` |
| `PORT`, `HOST`               | service   | `3000`, `0.0.0.0` by default                                           |
| `LOG_LEVEL`                  | both      | `info` by default                                                      |
| `RABBITMQ_URL`               | service   | `amqp://notification:<password>@<host>:5672` (broker user)             |
| `OIDC_ISSUER`                | service   | `<keycloak>/realms/<realm>`, as in the tokens                          |
| `TOKEN_AUDIENCE`             | service   | `api` by default                                                       |
| `ACCESS_URL`                 | service   | the access service, such as `http://access:3000`                       |
| `SMTP_URL`                   | service   | `smtp://<host>:<port>` or `smtps://…`; a login in it makes it a secret |
| `SMTP_REQUIRE_TLS`           | service   | `true` by default; `false` only for a local server without TLS         |
| `EMAIL_FROM`                 | service   | the sender address, required                                           |
| `EMAIL_DISPATCH_INTERVAL_MS` | service   | the pause between dispatcher rounds, `2000` by default                 |
| `OTEL_*`                     | service   | standard OpenTelemetry variables (docs/adr/0006)                       |

The database, both roles and the broker user come from `infra/postgres/init/` and `infra/rabbitmq/provision.sh`, which list `notification`. `pnpm web:dev|web:e2e` start the service locally on port `portBase+405`, with `SMTP_URL` pointing at the local Mailpit (`SMTP_REQUIRE_TLS=false`).
