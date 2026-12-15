import { createClient } from 'redis';

function defaultClient(url: string) {
  return createClient({ url });
}

/** A Redis client with the library's default options (RESP3, no modules or scripts). */
export type RedisClient = ReturnType<typeof defaultClient>;

export function createRedisClient(url: string): RedisClient {
  return defaultClient(url);
}
