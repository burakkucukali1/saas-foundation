# @workspace/tenancy

Where a tenant's data lives, for services made from the template. The decision and its reasons are in [ADR 0015](../../docs/adr/0015-tenant-provisioning-saga-and-silo-placement.md).

## Placements (`src/placements.ts`)

- A service learns each tenant's placement (`pool` or `silo`) from the tenancy service's `tenancy.tenant.provisioned.v1`, into the table `tenant_placements` of its own database. The template's migration creates it.
- `placementHandlers()` are the consumer's handlers; start them with `startConsumer` under the name `PLACEMENT_CONSUMER`.
- `readPlacement(pool, tenantId)` reads it in the tenant's transaction; `recordPlacement` writes it. A placement never changes once recorded: the same one again does nothing, another one is an error.
- A tenant without a placement is not served: `TenantNotProvisionedError`, which services answer with 503.

## Connections (`src/pools.ts`)

- `tenantPools({ pool, service, connectionString, logger })` gives the pool that holds a tenant's data: the service's pool for a pool tenant, a pool on `<service>_<tenant hex>` for a silo tenant.
- A silo pool is opened on first use, once per instance, after the same row-level security check as at start-up (`SiloRowSecurityError` otherwise). `onSiloPool` runs once for each, to start its outbox relay.
- Placements are cached once known. `end()` closes the silo pools, not the service's pool.
- `singlePool(pool)` gives every tenant the same pool, for tests and tools.

## Migrations (`src/silo-migrations.ts`)

- `migrateServiceAndSilos` migrates the service's database, then every silo database its migrator owns, with the same migrations. A failing silo stops the step.

## Tests

- `pnpm --filter @workspace/tenancy test` — unit tests
- `pnpm --filter @workspace/tenancy test:integration` — routing, the silo row-level security check and placements against real PostgreSQL (Docker)
