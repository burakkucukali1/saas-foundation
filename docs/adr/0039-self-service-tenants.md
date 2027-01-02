# 0039. A user without a tenant makes one for themselves through one tenancy endpoint over the provisioning saga

- Status: Accepted
- Date: 2026-12-28
- Amends: docs/adr/0015 (an HTTP route runs the saga, for self-service), docs/adr/0035 (the abuse controls it named as a prerequisite of self-service), docs/adr/0019 (a self-service tenant starts on the self-service plan), docs/adr/0021 (a second service email: the welcome email)
- Amended by: docs/adr/0048 (the welcome email is queued and retried)

## Context

Until now only an operator made tenants, with `pnpm cli tenant create` (ADR 0015). The stage asks:

- a signed-in user without a tenant creates one, through the provisioning saga;
- they become its owner;
- it starts on the single-member plan;
- they get a welcome email;
- no product-specific steps.

The plan's key decision is a thin web flow and one tenancy endpoint over the existing saga.

Earlier ADRs left conditions for this:

- ADR 0015: "There is no HTTP route for provisioning. Self-service sign-up would need one, with its own abuse controls."
- ADR 0035: limits on invitation emails per tenant and per address are "a prerequisite of self-service sign-up", when anyone can make a tenant. Self-service sign-up must turn on email verification.

## Decision

**One endpoint, `POST /tenants` in the tenancy service, runs the provisioning saga for the caller.**

- It takes `{slug, name, locale}`.
- The owner is the caller's token subject, and the placement is always pool. Neither can be chosen: the body is a strict object.
- It asks no permission, like accepting an invitation: the caller is a member of nothing yet.
- It answers 201 with `{id, slug, name}`.
- Its errors:
  - 403: no verified address;
  - 409: the slug is taken, the user is a member of a tenant already, or another request of theirs is running;
  - 422: a provisioning rule;
  - 503: no broker, or the saga failed. It was undone, unless the undo failed too; then the same request again goes on from there.

**The rule is the abuse control.** A user may make a tenant only:

- with a verified address. The token's `email` is set only when `email_verified` is true (`Principal.email`), so an unverified account gets 403;
- while they are a member of no tenant, in any status.

That makes one tenant per account without one. Two requests at once cannot make two:

- each takes an advisory session lock on `tenancy.self-service:<subject>`, held until the tenant is active (not through the welcome email);
- the second gets 409.

A saga of the user that stopped half-way, before or after its owner step, is finished with its own slug only (the user's own membership in it does not count against them). A request with another slug gets 409 until an operator finishes or retries the first one (`pnpm cli tenant create`).

To see this across tenants, the tenancy database gets two things:

- the policy `provisioning_sagas_of_owner`: a `SELECT` of the user's own sagas under `app.subject`;
- an index on the owner.

The slug of such a saga's tenant is read under `app.provisioning`, since there is no membership yet before the owner step.

**Sign-ups are bounded, so they cannot take the service's connections.** A request holds two session locks (its user's and its slug's) for the whole saga, a connection each. The service gives the locks a pool of their own (`SELF_SERVICE_CONCURRENCY` × 2 = 4 connections), apart from the pool of its transactions, and runs at most two requests at once; a third is answered 503 at once. A copied product that turns on self-registration raises the bound together with the lock pool, or moves to a queue.

**The saga is the same one, with an origin.**

- The saga stores how the tenant came to be, `origin`: `operator` (the default, and every saga before this) or `self-service`.
- `tenancy.tenant.provisioned.v1` carries it: `{placement, origin}`. This is a compatible change: an optional field (`using-the-foundation.md`), and an event without it is an operator's.
- A later run keeps the origin the saga was registered with, from the CLI too. `isSameRequest` does not compare it.

**The running service confirms the owner per request.** Each request opens its own exclusive reply queue (`brokerOwnerConfirmations`) before anything is published, and closes it after. The service's outbox relay publishes the owner's membership.

- This is recommended over one long-lived listener: that one would need reconnecting, and would keep every answer it ever heard.
- `OWNER_CONFIRMATION_TIMEOUT_MS` (default 15 s, at most 20 s) bounds the wait. After it, the saga is undone, the tenant is marked failed, and the request answers 503. With the welcome email's 10 s, a request takes at most about 30 s.
- The web app waits 45 s for its call to tenancy, and the browser 60 s.

**The entitlement service picks the plan.**

- A new consumer, `tenancy-tenant-plans`, starts a `self-service` tenant on `SELF_SERVICE_PLAN` (`solo`: one member) when the tenant has no plan yet.
- An operator's plan or a subscription that came first stays.
- It publishes no `entitlement.plan.changed.v1`: a first plan is not a change, and nobody needs telling.
- Tenancy names no plan: the catalog is entitlement's, and a copied product picks its own.

**The welcome email is a second service email of the notification service** (as the invitation email, ADR 0035):

- `POST /tenants/{id}/welcome-emails` `{to, locale, tenantName}`, for tenancy's own token only, stored nowhere;
- the text is code in English and German, plain text, with no link;
- tenancy sends it after the tenant is active, to the verified address, in the language the user chose, and waits at most 10 s;
- it is best effort: a failure is logged and the tenant stays.

**The web flow is thin.**

- The home page's empty state shows a form (name and slug), and the app's language goes along.
- `POST /api/tenants` forwards it with the user's token. On success, the browser opens `/t/{slug}`.
- The form checks only what the service would refuse anyway, and explains a refusal by its status.

**Invitation emails get a daily budget per tenant, besides the plan.**

- A self-service tenant starts on `solo`, whose member limit of 1 is taken by the owner. Open invitations hold seats (ADR 0035), so once the plan is set it can send no invitation until it buys a plan through billing.
- The plan alone is not enough. Until entitlement has consumed the event (a lag, a consumer down, or deployed out of order), the tenant is on the default plan (3 members). Withdrawing an invitation frees its seat, so inviting, withdrawing and inviting again would send emails without end, with a tenant name the user chose.
- So a tenant makes at most `INVITATIONS_PER_DAY` (a tenancy setting, 20 by default) invitations in the last 24 hours, withdrawn ones included. `web:dev` and `web:e2e` set 10 000, as their database keeps the e2e tenants and their invitations from run to run. One more is answered 409, as the member limit is. It is counted under the tenant row's lock, in the same query as the seats, so two invitations at once cannot both pass it.
- This is the per-tenant limit ADR 0035 deferred. It is recommended over "no plan means a limit of 1": that would also hold back an operator's tenant while entitlement lags, and would not bound the withdraw-and-invite loop of a paying tenant.
- A per-address limit (one address invited by many tenants) stays deferred: each tenant costs a verified account and is bounded by the budget.

**Keycloak's self-registration stays off.** The stage starts from "a signed-in user". Turning registration on also needs `verifyEmail` and an SMTP server for Keycloak (unverified here: not run in this stage), and it is deferred. The endpoint already requires a verified address, so turning it on later changes nothing here.

### Alternatives considered

- **The web app calls the saga's steps itself.** Rejected: business logic in the frontend, and no compensation.
- **A sign-up service.** Rejected: there is one implementation and no second use. The saga and the registry are tenancy's.
- **Tenancy assigns the plan with a service call to entitlement.** Rejected: a synchronous dependency for what an event already says, and tenancy would have to know plan keys.
- **A long-lived confirmation listener in the service.** Rejected for now (see above). A busy sign-up flow may want one later, with reconnects and a bounded memory.
- **Treat a tenant without a plan as a limit of 1.** Rejected: see above.
- **A per-address rate limit now.** Deferred (see above).

## Consequences

- Anyone with a verified account in the realm can make one tenant. The local realm has no self-registration, so there it means alice, bob and the e2e users.
- An account that leaves all its tenants can make one again. That is acceptable: the limit is one at a time.
- A tenant whose saga failed keeps its slug (ADR 0015). Retrying with the same slug and name finishes it, from the web or the CLI.
- `pnpm web:e2e` makes a new fictional user in the local realm for every run (`E2E_SIGNUP_USER`, through `kcadm` with the password on stdin). The users stay in the local realm like the tests' other data.
- The provisioned event has a new optional field. Consumers built from this repository read it; a consumer with an older strict copy of the contract would refuse it, so consumers deploy before tenancy.
- After pulling, nothing needs doing by hand: tenancy's migration runs when the service starts (`web:dev`, `web:e2e`, or its image's migration step), and there is no new secret.
