---
'@workspace/billing-service': minor
'@workspace/entitlement-service': minor
'@workspace/audit-service': minor
'@workspace/contracts': minor
'@workspace/messaging': minor
'@workspace/http': minor
'@workspace/web': minor
'@workspace/scripts': minor
---

A billing service (docs/adr/0037): subscriptions bought on a payment provider's hosted pages set
the tenant's plan. One port, `PaymentProvider`, with a fake adapter (development and tests, refused
in production) and Stripe (off unless configured; its calls are unverified until checked against
Stripe's test mode). Webhooks are verified in the adapter, deduplicated through the inbox, and
answered by reading the provider's current state, which is published as
`billing.subscription.changed.v1`. The entitlement service applies it forwards only (ended: the
default plan) and gets the example plans `solo` and `team`; audit records it. The web app has a
billing panel and needs `BILLING_URL`. `@workspace/messaging` exports `recordInInbox`;
`@workspace/http` gets raw-body routes for webhooks. Run `pnpm env:init` and `pnpm infra:provision`
after pulling.
