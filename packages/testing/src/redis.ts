import { randomBytes } from 'node:crypto';
import { GenericContainer, Wait, type StartedNetwork } from 'testcontainers';
import { readComposeService, readProjectName, unescapeCompose } from './compose-service.ts';
import { findRepositoryRoot, pinRyukImage } from './postgres.ts';

// A throwaway Redis for integration tests, configured like the local infrastructure: same image
// digest, same users and access lists (from infra/compose.yaml), random passwords.

const REDIS_PORT = 6379;
/** Host name of Redis for other containers on the network given to startTestRedis. */
export const REDIS_NETWORK_ALIAS = 'redis';

/** A Redis user of infra/compose.yaml: `admin` or a consumer such as `web`. */
export type RedisUser = string;

/**
 * The users of the compose service and the variable of each password: every variable
 * `REDIS_<USER>_PASSWORD` in its environment belongs to the user `<user>`.
 */
export function redisUsers(environment: Readonly<Record<string, string>>): Map<RedisUser, string> {
  const users = new Map<RedisUser, string>();
  for (const variable of Object.keys(environment)) {
    const user = /^REDIS_([A-Z0-9_]+)_PASSWORD$/.exec(variable)?.[1];
    if (user !== undefined) users.set(user.toLowerCase(), variable);
  }
  return users;
}

export interface TestRedisOptions {
  /** Docker network to join, so other test containers can reach Redis as REDIS_NETWORK_ALIAS. */
  readonly network?: StartedNetwork;
}

export interface TestRedis {
  /** `redis://<user>:<password>@<host>:<port>` for the given user. */
  url(user: RedisUser): string;
  /** The same, for containers on the network given in the options. */
  networkUrl(user: RedisUser): string;
  /** The prefix the user's keys must have, `<project-name>:<user>:` (the administrator has none). */
  keyPrefix(user: RedisUser): string;
  stop(): Promise<void>;
}

/** Starts Redis in a container. Docker must be running. Call stop() in afterAll. */
export async function startTestRedis(options: TestRedisOptions = {}): Promise<TestRedis> {
  pinRyukImage();
  const root = findRepositoryRoot();
  const service = readComposeService(root, 'redis');
  const command = service.command?.map(unescapeCompose);
  if (command === undefined)
    throw new Error('infra/compose.yaml: the redis service has no command');
  const users = redisUsers(service.environment);
  const passwords = Object.fromEntries(
    [...users.values()].map((variable) => [variable, randomBytes(24).toString('base64url')]),
  );
  let builder = new GenericContainer(service.image)
    .withUser('redis')
    .withEntrypoint(['sh', '-c'])
    .withCommand(command)
    .withEnvironment(passwords)
    .withExposedPorts(REDIS_PORT)
    .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'));
  if (options.network !== undefined) {
    builder = builder.withNetwork(options.network).withNetworkAliases(REDIS_NETWORK_ALIAS);
  }
  const container = await builder.start();
  const projectName = readProjectName(root);

  const url = (user: RedisUser, host: string, port: number): string => {
    const password = passwords[users.get(user) ?? ''];
    if (password === undefined) throw new Error(`infra/compose.yaml defines no Redis user ${user}`);
    return `redis://${user}:${encodeURIComponent(password)}@${host}:${String(port)}`;
  };
  return {
    url: (user) => url(user, container.getHost(), container.getMappedPort(REDIS_PORT)),
    networkUrl(user) {
      if (options.network === undefined) throw new Error('startTestRedis got no network');
      return url(user, REDIS_NETWORK_ALIAS, REDIS_PORT);
    },
    keyPrefix: (user) => `${projectName}:${user}:`,
    async stop() {
      await container.stop();
    },
  };
}
