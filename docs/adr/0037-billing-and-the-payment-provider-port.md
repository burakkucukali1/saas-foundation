# 0037. Billing through a payment provider port, with webhooks that set the plan

- Status: Accepted
- Date: 2026-12-28
- Amended by: docs/adr/0050 (ending the subscription is in the settings' danger zone, behind a confirmation), docs/adr/0051 (billing has a page of its own, `/t/<slug>/billing`, which the return path may name too), [0066](0066-who-acted-in-plan-and-billing-events.md) (the event names who acted; ending and resuming run under the tenant's lock)

## Context

Plans and limits existed (docs/adr/0019), but only an operator could change a tenant's plan.
The task: a `billing` service from `pnpm service:new` with:

- a port for payment providers;
- its own model (plans mapped to entitlement plan keys, subscriptions, invoices, provider refs);
- webhooks verified in the adapter, normalized, deduplicated through the inbox and published as
  `billing.*`, so that the entitlement service changes the plan and its limits;
- a fake adapter and a shared contract suite, and Stripe as the first real adapter, off unless
  configured;
- hosted checkout only: no card data, and no provider SDK in the web app;
- a downgrade rule for tenants above the new limit.

Questions:

- Where does a webhook's tenant come from? A webhook carries no access token and no tenant path.
- How do duplicated and out-of-order deliveries not undo a newer state? Stripe documents both: no
  ordering guarantee, and the same event may come more than once.
- How does the entitlement service tell an old subscription event from a new one?
- Which plan does a tenant have once its subscription ends?
- What happens to a tenant above the limit of its new plan?

## Decision

- **A platform service with one database.** Billing data is control-plane data, like entitlement's:
  one database for every tenant, pool or silo, no placement consumer and no silo database. Every
  table has `tenant_id` leading its key, under `FORCE ROW LEVEL SECURITY`.
- **One port, `PaymentProvider`** (`services/billing/src/application/provider.ts`): create a
  customer, a hosted checkout page for a plan, a portal page; cancel at period end or resume; read the
  customer's current subscription; verify and parse a webhook into `subscription`, `invoice` or
  `ignored`. Three choices by `BILLING_PROVIDER`:
  - `none` (the default): reading works, everything else answers 503;
  - `fake`: in memory, with its own hosted pages served by billing, and webhooks signed with
    HMAC-SHA256 and a random secret of the process. It runs only with `NODE_ENV` `development` or `test` (the image sets `production`), so a
    mistyped or new environment name never gets it;
  - `stripe`: the `stripe` SDK, pinned to 23.4.0 with API version `2026-12-16.endive`.
- **Only the adapter imports the SDK.** A `check:deps` rule (`payment-sdk-only-in-its-adapter`)
  refuses `stripe` and the `@stripe/*` packages (the browser's `@stripe/stripe-js` among them)
  outside `services/billing/src/infrastructure/stripe/` and billing's tests. The web
  app only gets a URL and sends the browser there.
- **A shared contract suite** (`test/support/payment-provider-contract.ts`): the webhook part runs for
  both adapters with signed sample deliveries (Stripe's through its own
  `generateTestHeaderString`). The API part runs for the fake always, and for Stripe only against
  its test mode with `STRIPE_TEST_SECRET_KEY` and `STRIPE_TEST_PRICES`; without them it is skipped.
- **The webhook names the customer; billing reads the state.** Billing finds the tenant through its
  own `provider_refs`. The webhook route has no tenant, so a transaction that sets
  `app.webhook_resolver` may read customer refs, and nothing else, past the tenant policy. Then, in
  the tenant's transaction:
  1. it locks the tenant's customer ref (`FOR UPDATE`), so deliveries of one tenant run one after
     another;
  2. it records the delivery in the inbox: consumer `webhooks-<provider>`, message id a UUIDv5 of
     `<provider>:<event id>`. A delivery seen before changes nothing;
  3. it reads the provider's current subscription, and stores it with the next `version` when it
     differs from the stored one;
  4. it enqueues `billing.subscription.changed.v1` in the same transaction.

  Because each delivery reads the current state instead of applying its own payload, a late or
  repeated delivery cannot undo a newer change. An invoice in a delivery is stored when its status
  moves forward (draft, open, uncollectible, then paid or void), so a late `invoice.created` cannot
  turn a paid invoice back to draft; a stored subscription is replaced only by a higher version.

  The provider is called while the lock is held. That keeps one tenant's syncs in order, at a cost:
  a slow provider holds a database connection and blocks the tenant's next delivery. Both are
  bounded: the lock wait is `lock_timeout` 5 s (a delivery that waits longer fails with 500 and the
  provider delivers it again), and the Stripe client has a 5 s timeout with one retry
  (ending and resuming make two calls, docs/adr/0066).

- **Status mapping.** Stripe's `active` and `trialing` are `active`; `past_due` is `past-due`, which
  keeps the plan while Stripe retries the payment; `unpaid`, `canceled`, `incomplete_expired`,
  `incomplete` and `paused` are `ended`. `unpaid` is what Stripe sets when its retries gave up, so
  the plan goes.

- **A stored subscription the provider no longer knows ends.** Checkout reads the provider before it
  refuses a second subscription (409), so a tenant is never stuck. The fake provider keeps customers
  across restarts (their ids only) but no subscriptions, and its portal's "end" always delivers a
  webhook: local data left from an earlier run then ends.
- **The event is the subscription, versioned.** `billing.subscription.changed.v1`
  (`packages/contracts/src/billing-v1.ts`): `{ plan, status, cancelAtPeriodEnd, version }`. `plan` is
  the entitlement plan (`BILLING_PLANS` maps each billing plan to one), or null for a price of no
  known plan. `status` is `active`, `past-due` or `ended`.
- **The entitlement service applies it forwards only.** Consumer `billing-subscriptions`: it keeps
  each tenant's last applied version (`subscription_versions`) and ignores older ones. `active` and
  `past-due` put the tenant on the plan; `ended`, or a null plan, put it on the default plan, `free`.
  A plan the catalog lacks is a permanent error (dead-letter queue). The plan change itself is the
  operator's use case (`decidePlanAssignment`), so `entitlement.plan.changed.v1` and `limit.reached`
  follow as before.
- **Operator and subscription: the later one wins.** Both write the same plan. An operator's
  assignment holds until the next subscription event, and the other way round. An operator who
  overrides a paying tenant should know that.
- **Downgrade: nobody is removed** (docs/adr/0024). A tenant above the new plan's member limit keeps
  its members. `entitlement.limit.reached.v1` is published, and invitations are refused until the
  tenant is below the limit again. The stage found no reason to do otherwise: removing members
  would need a choice of whom, which only the tenant can make.
- **Hosted pages only, and back to the tenant's page only.** Checkout and portal take a `returnPath`
  of the form `/t/<slug>` (or `/t/<slug>/billing`, docs/adr/0051); billing builds the URL from `WEB_APP_ORIGIN`. The web app's backend sets
  that path from the tenancy service's slug, never from the browser. The browser accepts a page URL
  only over https, or plain http on this machine (the fake).
- **Two example plans join the catalog**: `solo` (1 member) and `team` (10 members,
  `custom-roles`, `api-access`). Billing sells `team`; `solo` is for an operator, and for the
  end-to-end test, which proves that the limit rises.
- **Permissions:** `billing.subscription.read` and `billing.subscription.manage`, held by owners.
- **Stripe facts.** Checked in Stripe's documentation and in the installed SDK's type definitions:
  the `stripe.v1` namespace, webhook verification with `constructEvent`, the period end on
  `items.data[].current_period_end`, and the event names used. **Unverified until the test-mode
  suite runs with test keys:** the calls against Stripe itself, the test card `pm_card_visa`, and the
  newest-first order of the subscription list.

## Consequences

- A product gets subscriptions without touching card data: the web app shows a billing panel and
  sends the browser to the provider. The plan and its limits change seconds later, by events. The
  page shows the old plan until then.
- Deploying with Stripe needs:
  - a webhook endpoint at `https://<billing>/webhooks/stripe` with the `customer.subscription.*`,
    `checkout.session.completed` and `invoice.*` events;
  - the customer portal turned on in Stripe;
  - `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `STRIPE_PRICES` from a secret store
    (docs/adr/0018).

  The webhook route is reachable without a token by design: its signature is the check.

- Two concurrent first checkouts of one tenant could both create a customer at the provider. The
  store keeps the first (one customer per tenant and provider), both checkouts use it, and the other
  customer stays unused at the provider. That is accepted: it holds no subscription.
- Two checkout pages opened at once, before either is paid, can both be paid: the 409 check runs
  when a page is opened, not when it is paid. The provider then holds two subscriptions; billing
  reads the current one, and the other must be cancelled in the provider's dashboard. Preventing it
  needs the provider's own limit (Stripe's one-subscription-per-customer setting, unverified) and is
  deferred.
- `version` counts from what billing stores. If a tenant's subscription row were lost (a restore
  without it), billing would start again at 1, and entitlement would ignore every change as older
  until the count passes the last version it applied. A restore must keep billing's and
  entitlement's data from the same point; tooling for it is deferred.
- The return path is checked for its form (`/t/<slug>`), not for its tenant: billing does not know
  slugs. A caller with `billing.subscription.manage` could make the provider send the browser back
  to another tenant's page, which then shows only what that user may see there. The web app's
  backend always sets the tenant's own slug.
- Switching providers starts a new customer: refs are per provider. Moving live subscriptions is not
  supported.
- Verified by:
  - the contract suite for both adapters (Stripe's API part only with test keys);
  - use-case tests with the fake and an in-memory store (deduplication, out-of-order deliveries, a
    restarted provider, cancel and resume);
  - integration tests of the PostgreSQL store (row-level security, the resolver, serialization of
    concurrent deliveries, rollback of the inbox);
  - the image test, which also refuses the fake provider in production;
  - the entitlement service's tests of the consumer (versions, ended, unknown plans);
  - the end-to-end test: alice buys the team plan on the fake's page, and the members limit of her
    tenant goes from 1 to 10.
