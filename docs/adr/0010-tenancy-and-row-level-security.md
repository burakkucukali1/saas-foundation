# 0010. Tenancy: tenant registry, memberships and row-level security in every service

- Status: Accepted
- Date: 2026-12-15

## Context

docs/adr/0004 fixes the multi-tenancy model:

- pool and silo placement recorded in a tenant registry;
- many-to-many membership;
- the active tenant selected by a URL path slug;
- membership checked server-side;
- row-level security with `FORCE`, a runtime role that is neither owner nor `BYPASSRLS`, and a tenant setting per transaction.

docs/adr/0006 prescribes the transaction-scoped setting and the `NULLIF` policy form. docs/adr/0007 says the service template gets them in Stage 5.

Stage 5 acceptance criteria:

- A repository query that leaves out the tenant filter still returns only the current tenant's rows.
- No tenant context returns zero rows or an error.
- A pool of size 1 that alternates tenants leaks nothing.
- A non-member tenant gives 403.
- A CI test asserts that the runtime role is neither the table owner nor `BYPASSRLS`.

These tests are a permanent gate: a mistake here exposes one customer's data to another.

## Decision

### Tenant context in `@workspace/db`

- `withTenantTransaction(pool, tenantId, work)` runs `work` in one transaction. Its first statement is `SELECT set_config('app.tenant_id', $1, true)`.
  - The setting ends with COMMIT or ROLLBACK, so a pooled connection never carries it to its next user.
  - The tenant id must be a UUID, checked before a connection is taken.
- `withSettingsTransaction(pool, settings, work)` does the same for any `app.*` settings (`app.tenant_id` still only as a UUID). It has two users now:
  - `withTenantTransaction`;
  - the tenancy service's subject-scoped reads (`app.subject`).
- `rowSecurityProblems(db)` lists what would let the current role read past row-level security, in every schema except PostgreSQL's own:
  - a superuser or `BYPASSRLS` role, or membership in one (the role could `SET ROLE` to it);
  - a relation the role owns, directly or through a role it is a member of;
  - a table the role may `TRUNCATE`, which ignores row-level security;
  - a table without row-level security both `ENABLE`d and `FORCE`d, in any schema but the migration history, whether or not the role has privileges on it (it might reach it through a view or a function);
  - a materialized view or foreign table the role may read: neither can have row-level security, so neither is allowed.
- Every generated service checks this twice:
  - **At startup** (`rowSecurityHoldsAtStartup`): it refuses to start when anything is found, or when the check fails for any reason other than an unreachable database. When the database cannot be reached yet, it logs a warning and leaves the check to readiness.
  - **In readiness** (`rowSecurityReadiness`): `/health/ready` answers 503 while anything is found. That stops traffic only where the platform routes by readiness; the startup check does not depend on it.

- Not judged: `SECURITY DEFINER` functions and views without `security_invoker` run with their owner's rights. The owner is the migrator, which is neither superuser nor `BYPASSRLS` and is itself subject to `FORCE`, so neither bypasses row-level security today. A review of each such function or view is the guard; a check comes if one becomes common.

### Tables

Every table a service's runtime role can reach is under row-level security, `ENABLE` and `FORCE`. There are no exemptions. Data shared by all tenants still gets row-level security, with a policy that says so (`USING (true)`), so that sharing is a visible decision.

A tenant-scoped table:

- `tenant_id uuid NOT NULL` leads its primary key and its indexes. The tenancy service's own tables are the exceptions, named below. Ids are only unique within a tenant, so a duplicate id in another tenant reveals nothing.
- Its policy is `tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid`, as both `USING` and `WITH CHECK`. A transaction without a tenant sees no rows and can write none, and no row can be moved to another tenant.
- Repositories run every query through `withTenantTransaction`. They still filter by `tenant_id`, as a second line of defence and so that the indexes are used.

The template (`tooling/service-template`) and `examples/sample` follow this. The sample's `notes` table, its repository and its routes (`/tenants/{tenantId}/notes`) are tenant-scoped. The table's creating migration was changed in place: no database outside tests and local stacks holds it yet. A local database that ran the old version must be reset (`pnpm infra:reset --yes`); it would otherwise keep a `notes` table without row-level security, and the service would refuse to start.

### Tenancy service (`services/tenancy`)

Generated from the template.

- **Registry:** `tenants` holds id, slug, name, placement (`pool` | `silo`) and creation time.
  - The slug is the tenant's name in URLs: 3 to 63 lowercase letters, digits and inner hyphens, unique.
  - Placement is recorded only. Routing to silo databases comes with provisioning. **Since Stage 8:** silo tenants are routed to their own databases, and tenants have a status; see docs/adr/0015.
- **Memberships:** `memberships (tenant_id, subject)` is many-to-many. The subject is Keycloak's `sub`.
- **Key and index exceptions:** `tenants` is the registry, keyed by the tenant id itself. `memberships` also has an index led by `subject`, because a user's tenants are looked up by user.
- **Policies**, permissive, so they combine with OR per command:
  - a transaction scoped to a tenant (`app.tenant_id`) reads and writes that tenant's registry entry and memberships;
  - a transaction scoped to a user (`app.subject`) only reads that user's memberships and the tenants they belong to;
  - without either, nothing.
- **API**, all of it behind `requireAuthentication` (docs/adr/0009):
  - `GET /me/tenants` lists the caller's tenants;
  - `GET /tenants/{tenantSlug}` returns a tenant to a member.
  - A non-member gets **403**, and so does a slug that does not exist, so the answer does not tell which slugs are taken.
- Writes (creating tenants and memberships) belong to provisioning (Stage 8). The tests write as provisioning will: the app role, in a transaction scoped to the tenant. **Since Stage 8:** the provisioning CLI writes them this way (docs/adr/0015), and the API shows only active tenants.

### Who resolves the tenant

The web app's URLs carry the tenant slug (docs/adr/0004). The backend-for-frontend resolves the slug through `GET /tenants/{tenantSlug}` with the user's token. That call checks membership and returns the tenant id, and the backend-for-frontend then calls services with the id in the path. The web app's tenant routes come with the frontend foundation (Stage 9).

### Not decided here

Other services did not check membership themselves until Stage 7. **Decided in docs/adr/0013:** services ask the access service, through a short-lived cache that its events invalidate, whether the caller holds an operation's permission in the tenant of the path. Being allowed anything in a tenant needs an assignment in it: that is the membership check. Tokens carry no tenant claims, and services keep no local read model of memberships. Provisioning (Stage 8) keeps the tenancy service's memberships and the access service's assignments consistent.

## Consequences

- A forgotten `WHERE tenant_id = ...` no longer leaks data. A forgotten `FORCE`, an owned table, a materialized view or a `BYPASSRLS` role keeps the service from starting, or makes it not ready while it runs.
- Each test below can fail; the tenant-setting tests were checked against a session-scoped `set_config` (`false`), and two of them failed:
  - `packages/db` integration: an unfiltered query sees only the current tenant; no context gives zero rows and refused writes; no writes to or moves into another tenant; a pool of one connection alternating tenants, after commit and after rollback, leaks nothing; a new session that never had a setting sees nothing; `rowSecurityProblems` finds owners (also through membership), superusers, members of a `BYPASSRLS` role, missing `ENABLE` and `FORCE` (also outside `public`) and materialized views; the startup check refuses those and leaves an unreachable database to readiness.
  - The sample's integration tests: through the repository, an unfiltered query sees only the current tenant, no context sees and changes nothing, the same id in two tenants stays apart, and the runtime role is neither owner nor `BYPASSRLS`. The one-connection pool test lives in `packages/db` only.
  - The tenancy service's integration tests: a user sees only their own tenants and memberships, even unfiltered; no context sees nothing; a user can write nothing; over HTTP a member gets 200, and a non-member or an unknown slug gets 403.
  - The image tests: the running image reports `rowSecurity: ok` in readiness. That only the failing case makes it not ready is covered by the `packages/db` tests, not by the image tests.
- These tests run in CI with `pnpm test:integration`.
- Every query now runs in a transaction: three more round trips per repository call (`BEGIN`, `set_config`, `COMMIT`). Accepted for now; batching several queries in one `withTenantTransaction` is the remedy where it matters.
- Every new table needs `ENABLE`, `FORCE` and a policy in its migration, or the service does not start. Backfills under `FORCE` follow docs/adr/0011.
- `startTestPostgres` now accepts a service that infra/ provisions already (`tenancy`), so the template's tests work for platform services too.
- Open for provisioning (Stage 8): listing a user's tenants combines the tenant policy with an `EXISTS` over memberships by OR, which may not use an index on `tenants` as the registry grows (unverified; check with `EXPLAIN` on realistic data). A taken slug answers a unique violation that must reach callers as a generic conflict. **Since Stage 8:** provisioning answers a taken slug with a generic conflict (docs/adr/0015). The `EXPLAIN` check is still open.
