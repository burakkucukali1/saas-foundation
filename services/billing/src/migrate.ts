// Migration step: runs the forward-only SQL migrations as `<name>_migrator`, then exits. Run it before
// the service starts (a deploy step or init container), never from the running service.
import path from 'node:path';
import { loadConfigOrExit } from '@workspace/config';
import { runMigrations } from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { migrationConfig, SERVICE_NAME } from './config.ts';

const config = loadConfigOrExit(migrationConfig);
const logger = createLogger({ name: `${SERVICE_NAME}-migrations`, level: config.LOG_LEVEL });

try {
  const applied = await runMigrations({
    service: SERVICE_NAME,
    connectionString: config.MIGRATION_DATABASE_URL,
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  logger.info({ count: applied.length }, 'migration step finished');
} catch (error) {
  logger.error({ err: error }, 'migration step failed');
  process.exitCode = 1;
}
