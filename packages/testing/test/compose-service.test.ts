import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  composeExtraServices,
  readComposeService,
  readProjectName,
  unescapeCompose,
} from '../src/compose-service.ts';
import { findRepositoryRoot } from '../src/postgres.ts';
import { rabbitMqServices } from '../src/rabbitmq.ts';
import { redisUsers } from '../src/redis.ts';

const root = findRepositoryRoot();

describe('readComposeService', () => {
  it('reads the redis service with its digest-pinned image and its command', () => {
    const redis = readComposeService(root, 'redis');
    expect(redis.image).toMatch(/^redis:.+@sha256:[0-9a-f]{64}$/);
    expect(redis.command?.join(' ')).toContain('--user default off');
  });

  let temporary: string | undefined;
  afterEach(() => {
    if (temporary !== undefined) rmSync(temporary, { recursive: true, force: true });
    temporary = undefined;
  });

  it('refuses an image that is not pinned by digest', () => {
    temporary = mkdtempSync(path.join(tmpdir(), 'compose-service-'));
    mkdirSync(path.join(temporary, 'infra'));
    writeFileSync(
      path.join(temporary, 'infra', 'compose.yaml'),
      'services:\n  redis:\n    image: redis:8\n',
    );
    expect(() => readComposeService(temporary ?? '', 'redis')).toThrow('must be pinned by digest');
  });

  it('refuses a service that does not exist', () => {
    expect(() => readComposeService(root, 'no-such-service')).toThrow(
      'infra/compose.yaml has no usable no-such-service service',
    );
  });
});

describe('composeExtraServices', () => {
  it('reads the same services for both provisioning scripts, each with its passwords', () => {
    const postgres = readComposeService(root, 'postgres').environment;
    const rabbitmq = readComposeService(root, 'rabbitmq').environment;
    const extras = composeExtraServices(postgres);
    expect(composeExtraServices(rabbitmq)).toEqual(extras);
    for (const name of extras) {
      expect(Object.keys(postgres)).toContain(`${name.toUpperCase()}_APP_PASSWORD`);
      expect(Object.keys(rabbitmq)).toContain(`RABBITMQ_${name.toUpperCase()}_PASSWORD`);
    }
  });

  it('reads none when unset, and refuses an invalid name', () => {
    expect(composeExtraServices({})).toEqual([]);
    expect(composeExtraServices({ EXTRA_SERVICES: ' a1 b2 ' })).toEqual(['a1', 'b2']);
    expect(() => composeExtraServices({ EXTRA_SERVICES: 'Sample' })).toThrow('Invalid');
  });
});

describe('unescapeCompose', () => {
  it('turns Compose $$ escapes back into $ for containers started without Compose', () => {
    expect(unescapeCompose('">$$REDIS_WEB_PASSWORD" "~x:*"')).toBe('">$REDIS_WEB_PASSWORD" "~x:*"');
  });
});

describe('readProjectName', () => {
  it('reads the name from project.config.json', () => {
    expect(readProjectName(root)).toMatch(/^[a-z][a-z0-9-]*$/);
  });
});

describe('redisUsers', () => {
  it('finds a user for every REDIS_<USER>_PASSWORD variable of the service', () => {
    expect(
      redisUsers({
        REDIS_ADMIN_PASSWORD: 'x',
        REDIS_WEB_PASSWORD: 'y',
        REDIS_RATE_LIMIT_PASSWORD: 'z',
        OTHER: 'w',
      }),
    ).toEqual(
      new Map([
        ['admin', 'REDIS_ADMIN_PASSWORD'],
        ['web', 'REDIS_WEB_PASSWORD'],
        ['rate_limit', 'REDIS_RATE_LIMIT_PASSWORD'],
      ]),
    );
  });

  it('matches the users of the repository compose file', () => {
    const users = redisUsers(readComposeService(root, 'redis').environment);
    expect([...users.keys()].sort()).toEqual(['admin', 'web']);
  });
});

describe('rabbitMqServices', () => {
  it('finds the service users of the rabbitmq service, one per password variable', () => {
    const rabbitmq = readComposeService(root, 'rabbitmq');
    expect(rabbitMqServices(rabbitmq.environment)).toEqual([
      'tenancy',
      'access',
      'entitlement',
      'audit',
      'notification',
      'billing',
      // The sample's block (docs/adr/0017); `pnpm project:remove-sample` deletes it.
      ...(composeExtraServices(rabbitmq.environment).includes('sample') ? ['sample'] : []),
    ]);
  });

  it('ignores the administrator and other variables', () => {
    expect(
      rabbitMqServices({
        RABBITMQ_DEFAULT_USER: 'admin',
        RABBITMQ_DEFAULT_PASS: 'x',
        RABBITMQ_SAMPLE_PASSWORD: 'y',
      }),
    ).toEqual(['sample']);
  });
});
