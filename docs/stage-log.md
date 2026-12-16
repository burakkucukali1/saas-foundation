# Stage log

Each merged stage appends a short summary: what changed, the decisions taken, and what is deferred (docs/adr/0014). Details live in the ADRs and the CHANGELOG.

## Stage 7: access (2026-12-16)

**What changed**

- `services/access`: roles per tenant and assignments with a scope (the tenant or one resource), stored under row-level security. It offers a decision API that answers for the caller's own token and denies by default. The tenant's assignment list is paged and says when the limit cut it short (`hasMore`).
- `@workspace/contracts`: the permission catalog in code, with keys `<service>.<resource>.<action>`, and the `owner` system role. Also the access service's v1 API and event contracts.
- `@workspace/authz`: the access client.
  - Decisions are cached for 30 seconds, for at most 10,000 entries.
  - Each instance listens on its own queue and forgets cached decisions on access events. It forgets all of them on every reconnect.
  - Guards on every operation. A service refuses to start if an operation declares a permission that nothing checks.
- Service template and sample: every operation needs a token and a permission. `service:new` and `project:remove-sample` keep the catalog up to date.
- `issuerUrl` moved from the tenancy service into `@workspace/auth`.
- Workflow: Claude may open and squash-merge stage pull requests, under the three conditions of ADR 0014.

**Decisions**

- ADR 0013:
  - Permissions are code; roles and assignments are per-tenant data.
  - No escalation: giving, taking away, creating or deleting a role needs every permission of that role.
  - The last tenant-wide owner cannot be removed. The owner rows are locked first, so two concurrent removals cannot both succeed.
  - Only assignment changes and role deletion emit events; creating a role does not.
- ADR 0012 amendment: cache invalidation uses no inbox. Its message is only a hint to forget.
- ADR 0009 amendment: the token audience stays `api`.
- ADR 0014: Claude opens and merges stage pull requests under fixed conditions.

**Deferred**

- Removing a member's assignments when they leave a tenant: Stage 8 (tenant provisioning).
- The administrative revocation route: Stage 9, with platform administration.
- Per-service token audiences or a token exchange: before production, or once services are run by others.
- Editing a role's permissions, and paging the role list: when a product needs them.
- Limits per subject on the decision cache, if cache flooding turns out to matter.
- Accepted risks, recorded in ADR 0013:
  - a token can be replayed between services through the shared `api` audience;
  - a short window between a check and a write.

## Stage 8: tenant provisioning (2026-12-16)

**What changed**

- `pnpm cli tenant create --slug --name --owner [--placement pool|silo]` provisions a tenant as a saga, run by a CLI in the tenancy service. Its steps:
  - register the tenant;
  - create and migrate its own databases (silo only);
  - have the access service give the owner the `owner` role, and wait for its answer;
  - activate the tenant.
- A failure undoes the steps already done, in reverse, and marks the tenant `failed`. Running again returns an active tenant, resumes an unfinished run or retries a failed one. An undo that stopped half-way leaves the saga `compensating`; the next run finishes it before retrying, so it never goes forward from a half-undone saga.
- The tenancy service has an outbox and publishes `member.added`, `member.removed` and `tenant.provisioned`. Its API shows only active tenants.
- The access service gives and removes roles on those membership events and answers each `member.added`.
- `@workspace/tenancy` (new): services made from the template learn each tenant's placement from `tenant.provisioned` and route silo tenants to their own databases. A tenant they have not heard of gets 503.
- `@workspace/db` creates, lists and drops silo databases. A service's migration step migrates them too.

**Decisions**

- ADR 0015:
  - The orchestrator is an operator CLI. There is no HTTP route for provisioning.
  - The saga's state is in the tenancy database. Every step and every undo can run again without harm. `activate` is the pivot: nothing after it is undone.
  - Silo placement is only for tenant-data services (those made from the template); platform services keep every tenant in their own database.
  - Services learn placements from events and fail closed. A placement never changes.
  - A read-only lookup by slug across tenants, behind `app.provisioning`.
- ADR 0010, 0012 and 0013 amendments: placement routing, the generic conflict for a taken slug, the tenancy outbox and the owner role are done.

**Deferred**

- An API to add and remove members other than the owner (the access side handles any member already).
- Silo databases for a tenant-data service added after its silo tenants were provisioned.
- Moving tenants between placements; deleting tenants; self-service sign-up.
- A database role for creating silo databases outside local development (locally the superuser).
- A relay in the running tenancy service (only the CLI publishes for now).
- Running `pnpm cli` against the local infrastructure end to end: it needs the access service running there, which no local command starts yet (unverified; the CLI itself is tested end to end in containers).
- Accepted risks, recorded in ADR 0015:
  - the owner's removal on compensation is not confirmed before the tenant is marked failed (membership events carry versions, so out-of-order delivery cannot undo a later change);
  - the CLI runs the tenant-data services' migrations with their migrators' credentials, from a checkout;
  - every instance holds one pool per silo tenant.
