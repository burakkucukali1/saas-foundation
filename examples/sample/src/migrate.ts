// Migration step: runs the forward-only SQL migrations as `<name>_migrator`, then exits. Run it before
// the service starts (a deploy step or init container), never from the running service. It migrates
// the service's database and then every silo database of it (docs/adr/0015).
import path from 'node:path';
import { loadConfigOrExit } from '@workspace/config';
import { createLogger } from '@workspace/logger';
import { migrateServiceAndSilos } from '@workspace/tenancy';
import { migrationConfig, SERVICE_NAME } from './config.ts';

const config = loadConfigOrExit(migrationConfig);
const logger = createLogger({ name: `${SERVICE_NAME}-migrations`, level: config.LOG_LEVEL });

try {
  const applied = await migrateServiceAndSilos({
    service: SERVICE_NAME,
    connectionString: config.MIGRATION_DATABASE_URL,
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  const count = Object.values(applied).reduce((sum, names) => sum + names.length, 0);
  logger.info({ databases: Object.keys(applied).length, count }, 'migration step finished');
} catch (error) {
  logger.error({ err: error }, 'migration step failed');
  process.exitCode = 1;
}
