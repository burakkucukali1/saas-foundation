// The tenant-aware connection factory (docs/adr/0015): the pool of the database that holds a
// tenant's data. Pool tenants use the service's database; a silo tenant uses its own
// `<service>_<tenant hex>` database, with the same app role and the same row-level security.
// Two implementations of the idea would be one too many: services use this one, tests pass a
// single pool through `singlePool`.
import {
  createPool,
  listSiloDatabases,
  rowSecurityProblems,
  siloDatabaseName,
  withDatabase,
} from '@workspace/db';
import type { Logger } from '@workspace/logger';
import type pg from 'pg';
import { readPlacement, TenantNotProvisionedError } from './placements.ts';

/** Port the repositories use: the pool for a tenant's data. */
export interface TenantPools {
  /** Throws TenantNotProvisionedError for a tenant the service has not heard of. */
  forTenant(tenantId: string): Promise<pg.Pool>;
}

export interface TenantPoolsOptions {
  /** The app role's pool of the service's database; it also holds the placement read model. */
  readonly pool: pg.Pool;
  readonly service: string;
  /** The app role's connection string of the service's database; silo pools change only the database. */
  readonly connectionString: string;
  readonly logger: Logger;
  /** Connections of each silo pool (default 4): every silo tenant has one pool per instance. */
  readonly siloPoolSize?: number;
  /** Called once for each silo pool, for example to start an outbox relay on its database. */
  readonly onSiloPool?: (pool: pg.Pool, database: string) => void;
}

export interface ServiceTenantPools extends TenantPools {
  /** The silo pools opened so far, by database. */
  readonly siloPools: ReadonlyMap<string, pg.Pool>;
  /**
   * Opens a pool on every silo database of the service now, so their outbox relays (onSiloPool)
   * publish what earlier instances left, without waiting for a request. A silo that fails its check
   * is logged and skipped; a request for its tenant tries again. Returns the databases opened.
   */
  openSilos(): Promise<string[]>;
  /** Closes the silo pools (not the service's pool). */
  end(): Promise<void>;
}

export class SiloRowSecurityError extends Error {
  constructor(database: string, problems: readonly string[]) {
    super(`Row-level security does not hold in ${database}: ${problems.join('; ')}`);
    this.name = 'SiloRowSecurityError';
  }
}

export function tenantPools(options: TenantPoolsOptions): ServiceTenantPools {
  const { pool, service, logger } = options;
  /** Placements are cached once known: they never change while the service runs (moving is not supported). */
  const known = new Map<string, pg.Pool>();
  const silos = new Map<string, pg.Pool>();
  const opening = new Map<string, Promise<pg.Pool>>();

  async function openSilo(database: string): Promise<pg.Pool> {
    const silo = createPool({
      connectionString: withDatabase(options.connectionString, database),
      applicationName: `${service}-service`,
      logger,
      max: options.siloPoolSize ?? 4,
    });
    // The same check as at start-up (docs/adr/0010), for each silo database before it is used.
    const problems = await rowSecurityProblems(silo).catch(async (error: unknown) => {
      await silo.end();
      throw error;
    });
    if (problems.length > 0) {
      await silo.end();
      throw new SiloRowSecurityError(database, problems);
    }
    silos.set(database, silo);
    options.onSiloPool?.(silo, database);
    logger.info({ database }, 'silo pool opened');
    return silo;
  }

  /** One pool per database, also when several callers ask for it at once. */
  function siloPool(database: string): Promise<pg.Pool> {
    const open = silos.get(database);
    if (open !== undefined) return Promise.resolve(open);
    let silo = opening.get(database);
    if (silo === undefined) {
      silo = openSilo(database).finally(() => opening.delete(database));
      opening.set(database, silo);
    }
    return silo;
  }

  return {
    siloPools: silos,

    async openSilos() {
      const opened: string[] = [];
      let databases: string[];
      try {
        databases = await listSiloDatabases(pool, service);
      } catch (error) {
        // An unreachable database must not stop the start (docs/adr/0010): readiness reports it,
        // and each tenant's first request opens its pool.
        logger.warn({ err: error }, 'silo databases not listed');
        return opened;
      }
      for (const database of databases) {
        try {
          await siloPool(database);
          opened.push(database);
        } catch (error) {
          logger.error({ err: error, database }, 'silo pool not opened');
        }
      }
      return opened;
    },

    async forTenant(tenantId) {
      const cached = known.get(tenantId.toLowerCase());
      if (cached !== undefined) return cached;
      const placement = await readPlacement(pool, tenantId);
      if (placement === undefined) throw new TenantNotProvisionedError();
      if (placement === 'pool') {
        known.set(tenantId.toLowerCase(), pool);
        return pool;
      }
      const opened = await siloPool(siloDatabaseName(service, tenantId));
      known.set(tenantId.toLowerCase(), opened);
      return opened;
    },

    async end() {
      await Promise.all([...silos.values()].map((silo) => silo.end()));
      silos.clear();
      known.clear();
    },
  };
}

/** One pool for every tenant: for tests and tools that know all data is in one database. */
export function singlePool(pool: pg.Pool): TenantPools {
  return { forTenant: () => Promise.resolve(pool) };
}
