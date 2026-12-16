// The migration step of a service with silo tenants (docs/adr/0015): the service's database first,
// then each of its silo databases, with the same migrations, so every tenant's schema is the same
// version. A failing silo stops the step: the deploy must not go on with a mixed schema.
import { listSiloDatabases, runMigrations, withDatabase } from '@workspace/db';
import type { Logger } from '@workspace/logger';
import pg from 'pg';

export interface MigrateAllOptions {
  readonly service: string;
  /** The migrator's connection string of the service's database. */
  readonly connectionString: string;
  readonly directory: string;
  readonly logger: Logger;
}

/** Applies pending migrations to the service's database and all its silo databases; returns them by database. */
export async function migrateServiceAndSilos(
  options: MigrateAllOptions,
): Promise<Record<string, string[]>> {
  const { service, connectionString, directory, logger } = options;
  const applied: Record<string, string[]> = {};
  applied[service] = await runMigrations({ service, connectionString, directory, logger });
  const lister = new pg.Pool({ connectionString, max: 1 });
  let silos: string[];
  try {
    silos = await listSiloDatabases(lister, service);
  } finally {
    await lister.end();
  }
  for (const database of silos) {
    applied[database] = await runMigrations({
      service,
      connectionString: withDatabase(connectionString, database),
      directory,
      logger,
    });
  }
  return applied;
}
