// Environment of the provisioning CLI (services/tenancy/src/cli.ts) for the local infrastructure:
// ports from project.config.json, passwords from .env. Values are passed to the child process, never
// printed. Node built-ins only.
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { ComposeContext } from '../infra/compose.ts';

/** The .env keys the provisioning CLI always needs. */
export const PROVISIONING_SECRETS = [
  'TENANCY_APP_PASSWORD',
  'TENANCY_MIGRATOR_PASSWORD',
  'RABBITMQ_TENANCY_PASSWORD',
  'POSTGRES_SUPERUSER_PASSWORD',
] as const;

/** Folders that hold services made from the template. */
const SERVICE_FOLDERS = ['services', 'examples'] as const;
const PLACEMENTS_MIGRATION = /^\d+_create-tenant-placements\.sql$/;
const SERVICE_NAME = /^[a-z][a-z0-9]{1,29}$/;

export interface TenantDataService {
  readonly name: string;
  /** Relative to the repository root, with forward slashes. */
  readonly migrations: string;
}

/**
 * The tenant-data services in the repository: those whose migrations create the placement read model
 * (the template's), which is what lets a service serve silo tenants (docs/adr/0015).
 */
export function findTenantDataServices(root: string): TenantDataService[] {
  const found: TenantDataService[] = [];
  for (const folder of SERVICE_FOLDERS) {
    const parent = path.join(root, folder);
    if (!existsSync(parent)) continue;
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory() || !SERVICE_NAME.test(entry.name)) continue;
      const migrations = path.join(parent, entry.name, 'migrations');
      if (!existsSync(migrations)) continue;
      if (readdirSync(migrations).some((file) => PLACEMENTS_MIGRATION.test(file))) {
        found.push({ name: entry.name, migrations: `${folder}/${entry.name}/migrations` });
      }
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function required(dotenv: Readonly<Record<string, string>>, keys: readonly string[]): void {
  const missing = keys.filter((key) => (dotenv[key] ?? '') === '');
  if (missing.length > 0) {
    throw new Error(`.env lacks ${missing.join(', ')}. Run \`pnpm env:init\` first.`);
  }
}

/**
 * The CLI's environment. A tenant-data service takes part in silo placement only when the local
 * infrastructure provisions it, that is when .env has its migrator's password.
 */
export function provisioningEnv(
  context: Pick<ComposeContext, 'root' | 'ports'>,
  dotenv: Readonly<Record<string, string>>,
  services: readonly TenantDataService[],
): Readonly<Record<string, string>> {
  required(dotenv, PROVISIONING_SECRETS);
  const { POSTGRES_PORT, RABBITMQ_AMQP_PORT } = context.ports;
  // 127.0.0.1, not localhost: the containers bind to IPv4, and localhost may resolve to ::1.
  const postgres = (role: string, secret: string, database: string): string =>
    `postgresql://${role}:${encodeURIComponent(dotenv[secret] ?? '')}@127.0.0.1:${String(POSTGRES_PORT)}/${database}`;
  const silos = services.filter(
    (service) => (dotenv[`${service.name.toUpperCase()}_MIGRATOR_PASSWORD`] ?? '') !== '',
  );
  return {
    DATABASE_URL: postgres('tenancy_app', 'TENANCY_APP_PASSWORD', 'tenancy'),
    MIGRATION_DATABASE_URL: postgres('tenancy_migrator', 'TENANCY_MIGRATOR_PASSWORD', 'tenancy'),
    RABBITMQ_URL: `amqp://tenancy:${encodeURIComponent(dotenv['RABBITMQ_TENANCY_PASSWORD'] ?? '')}@127.0.0.1:${String(RABBITMQ_AMQP_PORT)}`,
    ADMIN_DATABASE_URL: postgres('postgres', 'POSTGRES_SUPERUSER_PASSWORD', 'postgres'),
    SILO_SERVICES: silos
      .map((service) => `${service.name}=${path.join(context.root, service.migrations)}`)
      .join(','),
    ...Object.fromEntries(
      silos.map((service) => {
        const upper = service.name.toUpperCase();
        return [
          `${upper}_MIGRATION_DATABASE_URL`,
          postgres(`${service.name}_migrator`, `${upper}_MIGRATOR_PASSWORD`, service.name),
        ];
      }),
    ),
  };
}
