import { createLogger, type Logger } from '@workspace/logger';
import { createRedisClient } from './redis.ts';
import { createAuthService, discoverIdentityProvider, type AuthService } from './auth-service.ts';
import { readWebConfig, type WebConfig } from './config.ts';
import { cookieNames, type CookieNames } from './cookies.ts';
import { deriveSessionKey } from './session-crypto.ts';
import { createSessionStore } from './session-store.ts';

// Composition root of the backend-for-frontend: one Redis connection and one Keycloak
// configuration per server process, created on first use (not at build time).

export interface WebRuntime {
  readonly config: WebConfig;
  readonly cookies: CookieNames;
  readonly auth: AuthService;
  readonly logger: Logger;
}

let runtime: Promise<WebRuntime> | undefined;

async function createRuntime(): Promise<WebRuntime> {
  const config = readWebConfig(process.env);
  const logger = createLogger({ name: 'web' });
  const redis = createRedisClient(config.redisUrl);
  // Log the kind of failure only: messages of connection errors can contain the URL.
  redis.on('error', (error: unknown) => {
    logger.error({ error: error instanceof Error ? error.name : 'unknown' }, 'redis error');
  });
  await redis.connect();
  const store = createSessionStore({
    redis,
    keyPrefix: `${config.projectName}:web:`,
    key: deriveSessionKey(config.sessionEncryptionKey, config.projectName),
  });
  const identityProvider = await discoverIdentityProvider(config);
  return {
    config,
    cookies: cookieNames(config.projectName),
    auth: createAuthService({ identityProvider, store, baseUrl: config.baseUrl, logger }),
    logger,
  };
}

/** The process-wide runtime; a failed start is retried on the next call. */
export function webRuntime(): Promise<WebRuntime> {
  runtime ??= createRuntime().catch((error: unknown) => {
    runtime = undefined;
    throw error;
  });
  return runtime;
}
