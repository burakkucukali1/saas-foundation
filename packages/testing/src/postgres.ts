import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedNetwork } from 'testcontainers';
import { parse } from 'yaml';
import { z } from 'zod';
import { composeExtraServices } from './compose-service.ts';

// A throwaway PostgreSQL for integration tests, provisioned like the local infrastructure: same image
// digest and same provisioning script, both taken from infra/ so tests cannot drift from it.

const COMPOSE_FILE = 'infra/compose.yaml';
const PROVISION_SCRIPT = 'infra/postgres/init/10-service-databases.sh';
const CONTAINER_SCRIPT = '/docker-entrypoint-initdb.d/10-service-databases.sh';
export const SUPERUSER = 'postgres';

/**
 * Testcontainers' clean-up sidecar (Ryuk) gets the Docker socket, so it is pinned by digest like every
 * other image. Testcontainers reads the variable when it first starts Ryuk; pinRyukImage() overrides
 * any value from the environment, so a different, unpinned image cannot slip in.
 */
export const RYUK_IMAGE =
  'testcontainers/ryuk:0.14.0@sha256:7c1a8a9a47c780ed0f983770a662f80deb115d95cce3e2daa3d12115b8cd28f0';

const composeSchema = z.object({
  services: z.object({
    postgres: z.object({
      image: z.string().regex(/@sha256:[0-9a-f]{64}$/, 'must be pinned by digest'),
      environment: z.record(z.string(), z.string()),
    }),
  }),
});

export type PostgresService = z.infer<typeof composeSchema>['services']['postgres'];

export function pinRyukImage(env: NodeJS.ProcessEnv = process.env): void {
  env['RYUK_CONTAINER_IMAGE'] = RYUK_IMAGE;
}

export function findRepositoryRoot(start: string = import.meta.dirname): string {
  let directory = start;
  while (!existsSync(path.join(directory, 'pnpm-workspace.yaml'))) {
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error(`No pnpm-workspace.yaml above ${start}`);
    directory = parent;
  }
  return directory;
}

/** The postgres service of infra/compose.yaml: image and environment variable names. */
export function readPostgresService(root: string): PostgresService {
  const document: unknown = parse(readFileSync(path.join(root, COMPOSE_FILE), 'utf8'), {
    merge: true,
  });
  const result = composeSchema.safeParse(document);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`${COMPOSE_FILE} has no usable postgres service: ${problems.join('; ')}`);
  }
  const { image, environment } = result.data.services.postgres;
  return { image, environment };
}

/** Role passwords are passed as <ROLE>_PASSWORD (tenancy_app -> TENANCY_APP_PASSWORD). */
export function passwordVariable(role: string): string {
  return role === 'keycloak' ? 'KEYCLOAK_DB_PASSWORD' : `${role.toUpperCase()}_PASSWORD`;
}

/** Same rule as the provisioning script's EXTRA_SERVICES. */
const EXTRA_SERVICE = /^[a-z][a-z0-9]{1,29}$/;
/**
 * PostgreSQL's own databases, Keycloak's, and `pg` (roles `pg_*` are reserved): provisioning would
 * take over their ownership. The script refuses them too, plus the services it already provisions.
 */
const RESERVED_DATABASES: ReadonlySet<string> = new Set([
  'postgres',
  'template0',
  'template1',
  'keycloak',
  'pg',
]);
/**
 * Host name of the database for other containers on the network given to startTestPostgres. Fixed, so
 * start at most one test PostgreSQL per network.
 */
export const NETWORK_ALIAS = 'postgres';

/**
 * The extra services startTestPostgres must provision itself: the given names without those that
 * infra/ provisions already (they have password variables in the compose file), so a service may
 * always name itself. Throws on invalid names, PostgreSQL's and Keycloak's
 * databases, and names given twice.
 */
export function servicesToProvision(
  names: readonly string[],
  composeEnvironment: Readonly<Record<string, string>>,
): string[] {
  const invalid = names.filter((name) => !EXTRA_SERVICE.test(name));
  if (invalid.length > 0) throw new Error(`Invalid extra service names: ${invalid.join(', ')}`);
  const reserved = names.filter((name) => RESERVED_DATABASES.has(name));
  if (reserved.length > 0) {
    throw new Error(`Reserved extra service names: ${reserved.join(', ')}`);
  }
  const duplicates = names.filter((name, index) => names.indexOf(name) !== index);
  if (duplicates.length > 0) {
    throw new Error(`Duplicate extra service names: ${duplicates.join(', ')}`);
  }
  return names.filter((name) => !(passwordVariable(`${name}_app`) in composeEnvironment));
}

export interface TestPostgresOptions {
  /**
   * Services the test needs (for example `sample`). Those infra/ does not provision get the same
   * database and roles; those it provisions already are left as they are.
   */
  readonly extraServices?: readonly string[];
  /** Docker network to join, so other test containers can reach the database as NETWORK_ALIAS. */
  readonly network?: StartedNetwork;
}

export interface TestPostgres {
  readonly host: string;
  readonly port: number;
  /** Connection string for a provisioned role (`tenancy_migrator`, `tenancy_app`, `postgres`, ...). */
  connectionString(role: string, database: string): string;
  /** The same, for containers on the network given in the options (host NETWORK_ALIAS, port 5432). */
  networkConnectionString(role: string, database: string): string;
  stop(): Promise<void>;
}

/**
 * Starts PostgreSQL in a container with random passwords and the service databases and roles from
 * the provisioning script. Docker must be running. Call stop() in afterAll.
 */
export async function startTestPostgres(options: TestPostgresOptions = {}): Promise<TestPostgres> {
  pinRyukImage();
  const root = findRepositoryRoot();
  const service = readPostgresService(root);
  const composeExtras = composeExtraServices(service.environment);
  const extraServices = servicesToProvision(options.extraServices ?? [], service.environment);
  const provisioned = [...composeExtras, ...extraServices];
  const passwords = new Map<string, string>();
  for (const name of Object.keys(service.environment)) {
    if (name.endsWith('_PASSWORD')) passwords.set(name, randomBytes(24).toString('base64url'));
  }
  for (const name of extraServices) {
    for (const role of [`${name}_migrator`, `${name}_app`]) {
      passwords.set(passwordVariable(role), randomBytes(24).toString('base64url'));
    }
  }
  const superuserPassword = passwords.get('POSTGRES_PASSWORD');
  if (superuserPassword === undefined) throw new Error('POSTGRES_PASSWORD missing in compose file');

  let builder = new PostgreSqlContainer(service.image)
    .withUsername(SUPERUSER)
    .withPassword(superuserPassword)
    .withDatabase(SUPERUSER)
    .withEnvironment({
      ...Object.fromEntries(passwords),
      ...(provisioned.length === 0 ? {} : { EXTRA_SERVICES: provisioned.join(' ') }),
    });
  if (options.network !== undefined) {
    builder = builder.withNetwork(options.network).withNetworkAliases(NETWORK_ALIAS);
  }
  const container = await builder
    .withCopyFilesToContainer([
      { source: path.join(root, PROVISION_SCRIPT), target: CONTAINER_SCRIPT, mode: 0o755 },
    ])
    .start();

  const host = container.getHost();
  const port = container.getPort();
  const url = (role: string, database: string, atHost: string, atPort: number): string => {
    const variable = role === SUPERUSER ? 'POSTGRES_PASSWORD' : passwordVariable(role);
    const password = passwords.get(variable);
    if (password === undefined) throw new Error(`No provisioned role ${role}`);
    return `postgres://${encodeURIComponent(role)}:${encodeURIComponent(password)}@${atHost}:${String(atPort)}/${encodeURIComponent(database)}`;
  };
  return {
    host,
    port,
    connectionString(role, database) {
      return url(role, database, host, port);
    },
    networkConnectionString(role, database) {
      if (options.network === undefined) throw new Error('startTestPostgres got no network');
      return url(role, database, NETWORK_ALIAS, 5432);
    },
    async stop() {
      await container.stop();
    },
  };
}
