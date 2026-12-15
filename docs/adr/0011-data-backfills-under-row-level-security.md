# 0011. Data backfills under FORCE row-level security: NO FORCE and FORCE inside the migration

- Status: Accepted
- Date: 2026-12-15

## Context

Every table is under `FORCE ROW LEVEL SECURITY` (docs/adr/0010), so its owner, the service's migrator role, is subject to the policies too. A migration that backfills data, such as `UPDATE notes SET ...`, runs without a tenant setting. It therefore updates zero rows, silently, and the migration still succeeds. docs/adr/0005 deferred the choice to Stage 5, with three options:

- (a) Backfill per tenant with a transaction-local tenant setting. The service's database does not hold the list of tenants (the tenancy service does), so the migration would first have to read every row's tenant, which `FORCE` hides. It also turns a one-statement backfill into a loop.
- (b) A separate `BYPASSRLS` role used only for backfills. Creating it needs a superuser, it is one more credential per service, and the migration runner deliberately refuses roles with `BYPASSRLS` or role memberships (docs/adr/0006).
- (c) `ALTER TABLE ... NO FORCE ROW LEVEL SECURITY` before the backfill and `FORCE` after it, in the same migration. Each migration runs in its own transaction, so if anything fails the rollback restores `FORCE`. Only the owner may run `ALTER TABLE`, and only that transaction sees the table without `FORCE`.

## Decision

Option (c). A backfill migration looks like this:

```sql
ALTER TABLE notes NO FORCE ROW LEVEL SECURITY;
UPDATE notes SET body = trim(body);
ALTER TABLE notes FORCE ROW LEVEL SECURITY;
```

- `ALTER TABLE` takes an `ACCESS EXCLUSIVE` lock until the migration commits. It blocks reads as well as writes until the migration commits. Each statement is capped by the migration's `statement_timeout` of 15 minutes; the transaction as a whole is not. That is acceptable for small tables: migrations already run with `lock_timeout` 5s as one deploy step.
- A backfill on a large table belongs either in batches over several migrations, or in a job run by the service under `withTenantTransaction`. Such a job gets the list of tenants from the tenancy service, because under `FORCE` the service's own database cannot list them.
- Under `NO FORCE` the owner skips `WITH CHECK` too. A backfill must therefore never change `tenant_id`: nothing would stop it from moving rows to another tenant.
- A materialized view must not be created or refreshed in a `NO FORCE` window. It would hold every tenant's rows, which is why materialized views are not allowed at all (docs/adr/0010).
- The app role never sees the table without `FORCE`. It is not the owner, so row-level security applies to it either way.
- A backfill that forgets `FORCE` at the end is refused before it runs: `assertSqlMigrations` requires every `ALTER TABLE ... NO FORCE ROW LEVEL SECURITY` to be followed by a `FORCE` on the same table in the same migration, and every `DISABLE ROW LEVEL SECURITY` by an `ENABLE`. It also refuses a `NO FORCE` or `DISABLE` it cannot follow, such as one combined with other actions or on a quoted table name. The check is best effort: it does not see statements inside `DO` blocks or dynamic SQL. Should a table still end up unforced, `rowSecurityProblems` (docs/adr/0010) reports it and the service refuses to start.
- A backfill that forgets `NO FORCE` updates zero rows and still succeeds. Where rows are expected, the migration should check its own row count in a `DO` block and raise when it is zero.

## Consequences

- One rule for every service, no extra role or credential, and the migration runner's role checks stay as they are.
- `packages/db` unit tests cover the `NO FORCE`/`FORCE` and `DISABLE`/`ENABLE` rule. Its integration tests show three things:
  - a naive backfill under `FORCE` updates no rows (the failure mode is real);
  - the `NO FORCE` / `FORCE` form updates every tenant's rows and leaves `FORCE` on;
  - a backfill that fails after `NO FORCE` rolls back to `FORCE`.
- The service template's README points to this ADR.
