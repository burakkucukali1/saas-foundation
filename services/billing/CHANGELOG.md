# @workspace/billing-service

## 1.0.0

### Minor Changes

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
- 39200f8: A new frame for the signed-in app (docs/adr/0051): shadcn/ui's sidebar with the workspace, icons, groups,
  a collapsed view with tooltips and a sheet on phones; a header with the page's title, flags in the
  language menu and a user menu; pages for projects (empty, for the product to fill) and billing; an
  upgrade button when there is a plan to buy. `@workspace/ui` no longer exports its own `SidebarHeading`
  and `NavLink`, and `Sidebar` is shadcn/ui's. The billing service accepts `/t/<slug>/billing` as a return
  path too: update it before the web app.

### Patch Changes

- cbad17b: The error pages retry with Next.js's `retry`, which fetches the page again, instead of `reset`
  (docs/adr/0047). The service images are built on `node:26.15.1-alpine` and bring their Alpine
  packages up to date (`apk upgrade` in the final `runtime` stage, which `pnpm images:scan` builds
  without the cache and `pnpm check:workflows` requires), which fixes busybox's CVE-2026-124747. `pnpm ui:test` checks
  an open menu with both themes, and every frame's error boundary has a test.
- Updated dependencies [283f718]
- Updated dependencies [6662365]
- Updated dependencies [a33692f]
- Updated dependencies [bb22798]
- Updated dependencies [797a66d]
- Updated dependencies [5a2aab6]
- Updated dependencies [0e110a1]
- Updated dependencies [0cbe5b4]
- Updated dependencies [ffa7fee]
- Updated dependencies [229139e]
  - @workspace/db@1.0.0
  - @workspace/auth@1.0.0
  - @workspace/http@1.0.0
  - @workspace/telemetry@1.0.0
  - @workspace/authz@1.0.0
  - @workspace/messaging@1.0.0
  - @workspace/config@1.0.0
  - @workspace/logger@1.0.0
