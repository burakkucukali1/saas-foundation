import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { GenericContainer, Wait, type StartedNetwork } from 'testcontainers';
import { composeExtraServices, readComposeService } from './compose-service.ts';
import { findRepositoryRoot, pinRyukImage } from './postgres.ts';

// A throwaway RabbitMQ for integration tests, provisioned like the local infrastructure: same image
// digest and the same settings, provisioning script and definitions (infra/rabbitmq), random
// passwords.

const AMQP_PORT = 5672;
const MANAGEMENT_PORT = 15672;
const PROVISION_DIRECTORY = 'infra/rabbitmq';
const CONTAINER_DIRECTORY = '/opt/provision';
/** The broker's settings, mounted by compose at the same place. */
const SETTINGS = {
  source: `${PROVISION_DIRECTORY}/rabbitmq.conf`,
  target: '/etc/rabbitmq/conf.d/20-foundation.conf',
};
/** Host name of the broker for other containers on the network given to startTestRabbitMq. */
export const RABBITMQ_NETWORK_ALIAS = 'rabbitmq';
const ADMIN = 'admin';

/** Same rule as the provisioning script's EXTRA_SERVICES. */
const EXTRA_SERVICE = /^[a-z][a-z0-9]{1,29}$/;

/**
 * The services of the compose file's rabbitmq environment: every `RABBITMQ_<SERVICE>_PASSWORD`
 * belongs to the broker user `<service>`.
 */
export function rabbitMqServices(environment: Readonly<Record<string, string>>): string[] {
  return Object.keys(environment)
    .map((variable) => /^RABBITMQ_([A-Z0-9]+)_PASSWORD$/.exec(variable)?.[1])
    .filter((name) => name !== undefined)
    .map((name) => name.toLowerCase());
}

export interface TestRabbitMqOptions {
  /** Services the test needs beyond those infra/ provisions (for example `sample`). */
  readonly extraServices?: readonly string[];
  /** Docker network to join, so other test containers can reach the broker as RABBITMQ_NETWORK_ALIAS. */
  readonly network?: StartedNetwork;
  /** False starts the broker without infra/rabbitmq/rabbitmq.conf, so with RabbitMQ's own limits. */
  readonly settings?: boolean;
}

export interface TestRabbitMq {
  readonly host: string;
  readonly port: number;
  /** `amqp://<user>:<password>@<host>:<port>` for a service user, or `admin` for the administrator. */
  url(user: string): string;
  /** The same, for containers on the network given in the options. */
  networkUrl(user: string): string;
  /** Base URL of the management API (administrator only). */
  readonly managementUrl: string;
  /** Basic authentication header of the administrator, for the management API. */
  readonly managementAuthorization: string;
  /** Runs the provisioning script again (idempotence). */
  provision(): Promise<{ exitCode: number; output: string }>;
  stop(): Promise<void>;
}

/** Starts RabbitMQ in a container. Docker must be running. Call stop() in afterAll. */
export async function startTestRabbitMq(options: TestRabbitMqOptions = {}): Promise<TestRabbitMq> {
  pinRyukImage();
  const root = findRepositoryRoot();
  const service = readComposeService(root, 'rabbitmq');
  const known = rabbitMqServices(service.environment);
  const extras = options.extraServices ?? [];
  const invalid = extras.filter((name) => !EXTRA_SERVICE.test(name));
  if (invalid.length > 0) throw new Error(`Invalid extra service names: ${invalid.join(', ')}`);
  if (new Set(extras).size !== extras.length) throw new Error('Duplicate extra service names');
  // As in startTestPostgres, a service that infra/ provisions already may name itself.
  const toProvision = extras.filter((name) => !known.includes(name));
  const provisioned = [...composeExtraServices(service.environment), ...toProvision];

  const passwords = new Map<string, string>(
    [ADMIN, ...known, ...toProvision].map((user) => [user, randomBytes(24).toString('base64url')]),
  );
  const password = (user: string): string => {
    const value = passwords.get(user);
    if (value === undefined) throw new Error(`No RabbitMQ user ${user}`);
    return value;
  };
  const environment: Record<string, string> = {
    RABBITMQ_DEFAULT_USER: ADMIN,
    RABBITMQ_DEFAULT_PASS: password(ADMIN),
    ...Object.fromEntries(
      [...known, ...toProvision].map((user) => [
        `RABBITMQ_${user.toUpperCase()}_PASSWORD`,
        password(user),
      ]),
    ),
  };

  let builder = new GenericContainer(service.image)
    // The node name, and so the data directory, depends on the host name.
    .withHostname('rabbitmq')
    .withEnvironment(environment)
    .withExposedPorts(AMQP_PORT, MANAGEMENT_PORT)
    .withCopyDirectoriesToContainer([
      { source: path.join(root, PROVISION_DIRECTORY), target: CONTAINER_DIRECTORY },
    ])
    // Wait for the server itself: a CLI command run as root before it has written its Erlang cookie
    // would create the cookie with the wrong owner, and the server would fail to start.
    .withWaitStrategy(Wait.forLogMessage('Server startup complete'))
    .withStartupTimeout(120_000);
  if (options.settings !== false) {
    builder = builder.withCopyFilesToContainer([
      { source: path.join(root, SETTINGS.source), target: SETTINGS.target },
    ]);
  }
  if (options.network !== undefined) {
    builder = builder.withNetwork(options.network).withNetworkAliases(RABBITMQ_NETWORK_ALIAS);
  }
  const container = await builder.start();

  const provision = async (): Promise<{ exitCode: number; output: string }> => {
    const result = await container.exec(['bash', `${CONTAINER_DIRECTORY}/provision.sh`], {
      env: provisioned.length === 0 ? {} : { EXTRA_SERVICES: provisioned.join(' ') },
    });
    return { exitCode: result.exitCode, output: result.output };
  };
  const first = await provision();
  if (first.exitCode !== 0) {
    await container.stop();
    throw new Error(`RabbitMQ provisioning failed:\n${first.output}`);
  }

  const host = container.getHost();
  const port = container.getMappedPort(AMQP_PORT);
  const url = (user: string, atHost: string, atPort: number): string =>
    `amqp://${encodeURIComponent(user)}:${encodeURIComponent(password(user))}@${atHost}:${String(atPort)}`;
  return {
    host,
    port,
    url: (user) => url(user, host, port),
    networkUrl(user) {
      if (options.network === undefined) throw new Error('startTestRabbitMq got no network');
      return url(user, RABBITMQ_NETWORK_ALIAS, AMQP_PORT);
    },
    managementUrl: `http://${host}:${String(container.getMappedPort(MANAGEMENT_PORT))}/api`,
    managementAuthorization: `Basic ${Buffer.from(`${ADMIN}:${password(ADMIN)}`).toString('base64')}`,
    provision,
    async stop() {
      await container.stop();
    },
  };
}
