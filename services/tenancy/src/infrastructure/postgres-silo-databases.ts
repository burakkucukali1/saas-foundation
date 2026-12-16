// Silo databases of the tenant-data services (docs/adr/0015): for a silo tenant, each such service
// gets a database `<service>_<tenant hex>`, created by an administrator connection with the same
// owner and privileges as the service's own database, then migrated by the service's migrator with
// the service's migrations. Platform services (access, ...) keep every tenant in their own database.
import {
  createSiloDatabase,
  dropSiloDatabase,
  runMigrations,
  siloDatabaseName,
  withDatabase,
} from '@workspace/db';
import type { Logger } from '@workspace/logger';
import pg from 'pg';
import type { SiloDatabases } from '../application/provisioning.ts';

export interface SiloService {
  readonly name: string;
  /** The migrator's connection string of the service's database; silos change only the database. */
  readonly migrationUrl: string;
  /** The service's migrations folder. */
  readonly migrations: string;
}

export interface SiloDatabaseOptions {
  /** An administrator's pool on the maintenance database `postgres` (see createSiloDatabase). */
  readonly admin: pg.Pool;
  /** The administrator's connection string; connections to new databases change only the database. */
  readonly adminUrl: string;
  readonly services: readonly SiloService[];
  readonly logger: Logger;
}

export function postgresSiloDatabases(options: SiloDatabaseOptions): SiloDatabases {
  const { admin, adminUrl, services, logger } = options;

  async function connectAdmin(database: string): Promise<pg.Client> {
    const client = new pg.Client({ connectionString: withDatabase(adminUrl, database) });
    await client.connect();
    return client;
  }

  return {
    async create(tenantId) {
      const created: string[] = [];
      for (const service of services) {
        const database = await createSiloDatabase({
          admin,
          connectAdmin,
          service: service.name,
          tenantId,
        });
        const applied = await runMigrations({
          service: service.name,
          connectionString: withDatabase(service.migrationUrl, database),
          directory: service.migrations,
          logger,
        });
        logger.info({ database, migrations: applied.length }, 'silo database ready');
        created.push(database);
      }
      return created;
    },

    async drop(tenantId) {
      for (const service of services) {
        await dropSiloDatabase({ admin, service: service.name, tenantId });
        logger.info(
          { database: siloDatabaseName(service.name, tenantId) },
          'silo database dropped',
        );
      }
    },
  };
}
