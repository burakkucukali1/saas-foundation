import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ACCESS_EVENTS } from '@workspace/contracts';
import { createLogger } from '@workspace/logger';
import { connectBroker, EVENTS_EXCHANGE, type BrokerConnection } from '@workspace/messaging';
import { startTestRabbitMq, type TestRabbitMq } from '@workspace/testing';
import { connect } from 'amqplib';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createAccessClient,
  startDecisionCacheInvalidation,
  type AccessCheck,
  type AccessClient,
} from '../src/index.ts';

// Acceptance criterion of Stage 7 (docs/adr/0013): a cached decision is forgotten within N seconds
// of the access service's event, here N = 5, against a real RabbitMQ provisioned like the local stack.

const N_SECONDS = 5;
const SERVICE = 'authztest';
const TENANT = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b01';
const logger = createLogger({ name: 'authz-test', level: 'silent' });

let rabbitmq: TestRabbitMq;
let access: BrokerConnection;
const stoppers: (() => Promise<void>)[] = [];

beforeAll(async () => {
  rabbitmq = await startTestRabbitMq({ extraServices: [SERVICE] });
  access = await connectBroker({ url: rabbitmq.url('access') });
});

afterEach(async () => {
  for (const stop of stoppers.splice(0).reverse()) await stop().catch(() => undefined);
});

afterAll(async () => {
  await access.close();
  await rabbitmq.stop();
});

/** A client whose access service answers `true`, counting the questions. */
function countingClient(): { client: AccessClient; asked: () => number } {
  let asked = 0;
  const client = createAccessClient({
    baseUrl: 'http://access.test',
    // Long enough that only an event can make it ask again within the test.
    cacheTtlMs: 10 * 60_000,
    fetch: () => {
      asked += 1;
      return Promise.resolve(Response.json({ allowed: true }));
    },
  });
  return { client, asked: () => asked };
}

async function listening(client: AccessClient) {
  const invalidation = startDecisionCacheInvalidation({
    client,
    service: SERVICE,
    broker: { url: rabbitmq.url(SERVICE) },
    logger,
    reconnectDelayMs: 100,
  });
  stoppers.push(() => invalidation.stop());
  await invalidation.ready;
  return invalidation;
}

function event(type: string, payload: unknown): Buffer {
  return Buffer.from(
    JSON.stringify({
      id: randomUUID(),
      type,
      tenantId: TENANT,
      correlationId: 'req-authz-1',
      occurredAt: new Date().toISOString(),
      payload,
    }),
  );
}

const userA: AccessCheck = {
  token: 'token-of-user-a',
  subject: 'user-a',
  tenantId: TENANT,
  permission: 'access.roles.read',
};

/** Polls until `client` has forgotten `userA`, and returns the seconds it took. */
async function secondsUntilForgotten(client: AccessClient, asked: () => number): Promise<number> {
  const started = Date.now();
  const before = asked();
  while (Date.now() - started < 20_000) {
    await client.isAllowed(userA);
    if (asked() > before) return (Date.now() - started) / 1000;
    await sleep(50);
  }
  throw new Error('The decision was never forgotten.');
}

describe('decision cache invalidation', () => {
  it(`forgets a cached decision within ${String(N_SECONDS)} seconds of the access event`, async () => {
    const { client, asked } = countingClient();
    await listening(client);
    await client.isAllowed(userA);
    await client.isAllowed(userA);
    expect(asked()).toBe(1);

    await access.publish(
      EVENTS_EXCHANGE,
      ACCESS_EVENTS.assignmentsChanged,
      event(ACCESS_EVENTS.assignmentsChanged, { subject: 'user-a' }),
      { persistent: true, userId: 'access', contentType: 'application/json' },
    );
    expect(await secondsUntilForgotten(client, asked)).toBeLessThan(N_SECONDS);
  });

  it('reaches every running instance, each with its own queue', async () => {
    const first = countingClient();
    const second = countingClient();
    await listening(first.client);
    await listening(second.client);
    await Promise.all([first.client.isAllowed(userA), second.client.isAllowed(userA)]);

    await access.publish(
      EVENTS_EXCHANGE,
      ACCESS_EVENTS.roleChanged,
      event(ACCESS_EVENTS.roleChanged, { roleId: randomUUID() }),
      { persistent: true, userId: 'access', contentType: 'application/json' },
    );
    expect(await secondsUntilForgotten(first.client, first.asked)).toBeLessThan(N_SECONDS);
    expect(await secondsUntilForgotten(second.client, second.asked)).toBeLessThan(N_SECONDS);
  });

  it('forgets every cached decision when its broker connection is lost', async () => {
    // Closes the listener's connection from the broker side, as a broker restart would. Earlier
    // tests' listeners use the same user and may still be listed, so only a connection that was not
    // there before this listener started counts. The management API lists a new connection only
    // after a short while, so this polls.
    const headers = { authorization: rabbitmq.managementAuthorization };
    const serviceConnections = async (): Promise<string[]> => {
      const response = await fetch(`${rabbitmq.managementUrl}/connections`, { headers });
      const connections = (await response.json()) as { name: string; user: string }[];
      return connections.filter((c) => c.user === SERVICE).map((c) => c.name);
    };
    const before = new Set(await serviceConnections());
    const { client, asked } = countingClient();
    await listening(client);
    await client.isAllowed(userA);
    expect(asked()).toBe(1);
    let names: string[] = [];
    const started = Date.now();
    while (names.length === 0 && Date.now() - started < 20_000) {
      names = (await serviceConnections()).filter((name) => !before.has(name));
      if (names.length === 0) await sleep(250);
    }
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const closed = await fetch(
        `${rabbitmq.managementUrl}/connections/${encodeURIComponent(name)}`,
        { method: 'DELETE', headers },
      );
      // 404: it closed on its own meanwhile, which serves as well.
      expect([200, 204, 404]).toContain(closed.status);
    }
    expect(await secondsUntilForgotten(client, asked)).toBeLessThan(N_SECONDS);
  });

  it('ignores an access event that another service routed into the exchange', async () => {
    const { client, asked } = countingClient();
    await listening(client);
    const userB = { ...userA, subject: 'user-b', token: 'token-of-user-b' };
    await client.isAllowed(userA);
    await client.isAllowed(userB);
    // Another service binds an exchange of its own to `events` and publishes the access type there
    // under its own (validated) user id.
    const attacker = await connect(rabbitmq.url('tenancy'));
    stoppers.push(() => attacker.close());
    const channel = await attacker.createConfirmChannel();
    await channel.assertExchange('tenancy.spoof', 'fanout', { durable: false, autoDelete: true });
    await channel.bindExchange(EVENTS_EXCHANGE, 'tenancy.spoof', '');
    stoppers.push(async () => {
      await channel.unbindExchange(EVENTS_EXCHANGE, 'tenancy.spoof', '');
    });
    channel.publish(
      'tenancy.spoof',
      ACCESS_EVENTS.assignmentsChanged,
      event(ACCESS_EVENTS.assignmentsChanged, { subject: 'user-a' }),
      { userId: 'tenancy' },
    );
    await channel.waitForConfirms();
    // A genuine event afterwards, on the same queue: once it has been applied, the spoofed one,
    // published before it, has been seen too.
    await access.publish(
      EVENTS_EXCHANGE,
      ACCESS_EVENTS.assignmentsChanged,
      event(ACCESS_EVENTS.assignmentsChanged, { subject: 'user-b' }),
      { persistent: true, userId: 'access', contentType: 'application/json' },
    );
    const started = Date.now();
    while (asked() === 2 && Date.now() - started < 20_000) {
      await client.isAllowed(userB);
      if (asked() === 2) await sleep(50);
    }
    expect(asked()).toBe(3);
    await client.isAllowed(userA);
    expect(asked()).toBe(3);
  });
});
