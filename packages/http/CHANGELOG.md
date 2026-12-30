# @workspace/http

## 1.0.0

### Minor Changes

- a33692f: Error reporting to Sentry for the services, the web server and the browser, configured by
  `SENTRY_DSN`, `SENTRY_ENVIRONMENT` and `SENTRY_RELEASE` and off without a DSN. Events are rebuilt
  from an allowlist and redacted with the logger's rules; only the service, the tenant id and the
  request id are attached. The CSP's `connect-src` gains Sentry's origin when a DSN is set, and
  `pnpm web:e2e` reports to a fake Sentry on this machine.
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
- ffa7fee: The results of actions are shown as toasts (Sonner through shadcn/ui, docs/adr/0049): success,
  warning and error, in every language, light and dark, closed by themselves, by a button or by the
  keyboard. One helper maps a failed request to a localized reason. A problem may carry a `code` that
  tells it from others with the same status; the tenancy service sends `already-invited`,
  `daily-limit`, `plan-limit`, `slug-taken` and `has-tenant`, the access service `last-owner` and
  `name-taken`. The theme file gains the colours `success` and `warning`: a copy
  adds both to `color` and `colorDark`.

### Patch Changes

- Updated dependencies [a33692f]
- Updated dependencies [797a66d]
  - @workspace/error-reporting@1.0.0
  - @workspace/logger@1.0.0
