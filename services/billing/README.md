# billing service

The billing service holds a tenant's subscription with a payment provider and tells the entitlement service which plan it pays for (docs/adr/0037). Payment happens on the provider's hosted pages only: no card data reaches this service or the web app. It was made from `tooling/service-template` with `pnpm service:new billing` (docs/adr/0007).

## The provider port

`src/application/provider.ts` is the port every payment provider implements (`PaymentProvider`):

- `createCustomer`, `createCheckoutSession` (a hosted checkout page for a plan), `createPortalSession` (the provider's page for the payment method, invoices and cancelling);
- `setCancelAtPeriodEnd` (cancel at the end of the period, or resume) and `readSubscription` (the customer's current subscription, as the provider has it now);
- `parseWebhook`: verifies the delivery's signature and turns it into one of three events: a subscription changed, an invoice, or something billing does not need.

| Adapter | `BILLING_PROVIDER` | Where                        | Use                                                                                |
| ------- | ------------------ | ---------------------------- | ---------------------------------------------------------------------------------- |
| none    | `none` (default)   | —                            | billing shows what it has and starts nothing (503)                                 |
| fake    | `fake`             | `src/infrastructure/fake/`   | development and the end-to-end tests; only with `NODE_ENV` `development` or `test` |
| Stripe  | `stripe`           | `src/infrastructure/stripe/` | the first real provider; off unless configured                                     |

- Both adapters pass the same contract suite (`test/support/payment-provider-contract.ts`). Stripe's part that calls its API runs only against Stripe's test mode, with keys (below).
- Only the adapter's own folder may import a provider SDK: `pnpm check:deps` refuses `stripe` and `@stripe/*` anywhere else (`payment-sdk-only-in-its-adapter`).
- Switching or adding a provider: docs/using-the-foundation.md, "Switching the payment provider".

## How a subscription is kept

- Billing's plans are `src/domain/billing.ts` (`BILLING_PLANS`): each names the entitlement plan it pays for (`team` → `team`). The provider's prices are mapped to them in the adapter's settings.
- A webhook names only the customer. Billing finds the tenant through `provider_refs`, locks that row, records the delivery in the inbox (`webhooks-<provider>`: a delivery is handled once, however often it comes), and then reads the provider's current subscription. So late or out-of-order deliveries cannot undo a newer state.
- A change is stored with the next `version`, and `billing.subscription.changed.v1` (`@workspace/contracts`) goes out through the outbox in the same transaction: `{ plan, status, cancelAtPeriodEnd, version, actor }`. `plan` is the entitlement plan, or `null` for a price of no known plan. `actor` is the user who ended or resumed the subscription here, else the system (docs/adr/0066).
- A stored subscription the provider no longer knows becomes `ended`; checkout checks that first, so a tenant is never stuck.
- The entitlement service puts the tenant on the plan (ended or none → the default plan) and ignores versions older than the one it has (docs/adr/0037).

## API

| Operation                                      | Permission                    |
| ---------------------------------------------- | ----------------------------- |
| `GET /tenants/{tenantId}/billing`              | `billing.subscription.read`   |
| `GET /tenants/{tenantId}/invoices?limit=`      | `billing.subscription.read`   |
| `POST /tenants/{tenantId}/checkout-sessions`   | `billing.subscription.manage` |
| `POST /tenants/{tenantId}/portal-sessions`     | `billing.subscription.manage` |
| `POST /tenants/{tenantId}/subscription/cancel` | `billing.subscription.manage` |
| `POST /tenants/{tenantId}/subscription/resume` | `billing.subscription.manage` |

- Checkout and portal take a `returnPath` of the web app (`/t/<slug>` or `/t/<slug>/billing`); the hosted page sends the browser back to `WEB_APP_ORIGIN` + that path, never anywhere else (400).
- Checkout answers 409 while the tenant has a current subscription: it is changed in the portal. Cancel, resume and the portal answer 409 for a tenant without one. Checkout, portal, cancel and resume answer 503 without a provider; reading still works (`provider: null`).
- Deny by default (docs/adr/0013): every route but `/health/*`, the webhook and the fake provider's pages requires an access token, and the access service decides on the permission in the tenant of the path.

| Unauthenticated route              | Checked by                                                    |
| ---------------------------------- | ------------------------------------------------------------- |
| `POST /webhooks/<provider>`        | the provider's signature (400 when it fails)                  |
| `/fake-provider/checkout/:id` etc. | the fake only: an unguessable session id, never in production |

- The webhook reads its body raw (at most 256 kB) for the signature, and logs only the outcome, never the body.

## Tenant data

- Control-plane data: one database for every tenant, pool or silo. There is no placement consumer and no silo database.
- `provider_refs`, `subscriptions` and `invoices` have `tenant_id` leading their keys, and `ENABLE` and `FORCE ROW LEVEL SECURITY` with the tenant policy. A tenant has one customer per provider.
- A webhook resolves its tenant in a transaction that sets `app.webhook_resolver`: that setting may read customer refs and change nothing.
- The service refuses to start, and is not ready, if its runtime role could read past row-level security (`@workspace/db`).

## Layers

Dependencies point inward only; `pnpm check:deps` enforces it.

| Folder               | Holds                                                                      |
| -------------------- | -------------------------------------------------------------------------- |
| `src/domain`         | Billing plans, subscriptions, invoices, return URLs                        |
| `src/application`    | Use cases; ports `PaymentProvider` and `BillingStore`; the event           |
| `src/infrastructure` | The PostgreSQL store, the fake provider, the Stripe adapter (`stripe` SDK) |
| `src/presentation`   | HTTP operations and handlers, the webhook route, the fake provider's pages |
| `src/main.ts`        | Composition root: configuration, provider, relay, server                   |

## Commands

- `pnpm --filter @workspace/billing-service test` — unit tests (fake provider, in-memory store, the contract suite)
- `pnpm --filter @workspace/billing-service test:integration` — PostgreSQL store and the built image (Docker); Stripe's test mode only with `STRIPE_TEST_SECRET_KEY` and `STRIPE_TEST_PRICES` set, else skipped
- `pnpm --filter @workspace/billing-service openapi` — regenerate `openapi.json` after changing `src/presentation/http/operations.ts`
- `docker build -f services/billing/Dockerfile .` — the image, from the repository root

## Running

The image runs the service by default; the migration step uses the same image with `node src/migrate.ts`.

| Variable                 | Used by   | Value                                                                |
| ------------------------ | --------- | -------------------------------------------------------------------- |
| `DATABASE_URL`           | service   | `postgres://billing_app:<password>@<host>:5432/billing`              |
| `MIGRATION_DATABASE_URL` | migration | `postgres://billing_migrator:<password>@<host>:5432/billing`         |
| `PORT`, `HOST`           | service   | `3000`, `0.0.0.0` by default                                         |
| `LOG_LEVEL`              | both      | `info` by default                                                    |
| `RABBITMQ_URL`           | service   | `amqp://billing:<password>@<host>:5672` (broker user)                |
| `OIDC_ISSUER`            | service   | `<keycloak>/realms/<realm>`, as in the tokens                        |
| `TOKEN_AUDIENCE`         | service   | `api` by default                                                     |
| `ACCESS_URL`             | service   | the access service, such as `http://access:3000`                     |
| `BILLING_PROVIDER`       | service   | `none` (default), `fake` or `stripe`                                 |
| `WEB_APP_ORIGIN`         | service   | the web app's origin, such as `https://app.example.com`; required    |
| `BILLING_PUBLIC_URL`     | service   | where browsers reach this service; the fake provider only            |
| `STRIPE_SECRET_KEY`      | service   | Stripe only: a secret or restricted key (`sk_…` or `rk_…`); a secret |
| `STRIPE_WEBHOOK_SECRET`  | service   | Stripe only: the endpoint's signing secret (`whsec_…`); a secret     |
| `STRIPE_PRICES`          | service   | Stripe only: every plan with its price, `team=price_…`               |
| `OTEL_*`                 | service   | standard OpenTelemetry variables (docs/adr/0006)                     |

The database, both roles and the broker user come from `infra/postgres/init/` and `infra/rabbitmq/provision.sh`, which list `billing`. `pnpm web:dev|web:e2e` start the service locally on port `portBase+406` with the fake provider.

Stripe: what this adapter does was checked against the installed SDK's types (stripe 23.4.0, API version `2026-12-16.endive`) and Stripe's documentation; the calls against Stripe itself are **unverified** until the test-mode suite has run with test keys.
