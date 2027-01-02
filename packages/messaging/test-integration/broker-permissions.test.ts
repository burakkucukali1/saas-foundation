import { randomUUID } from 'node:crypto';
import { startTestRabbitMq, type TestRabbitMq } from '@workspace/testing';
import { connect, type ConfirmChannel } from 'amqplib';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_MESSAGE_BYTES } from '../src/envelope.ts';
import { consumerTopology, declareConsumerTopology, EVENTS_EXCHANGE } from '../src/topology.ts';

// The broker users of infra/rabbitmq/provision.sh: each service may publish only its own event types,
// declare and consume only its own queues, and never reach another service's queue directly.

let rabbitmq: TestRabbitMq;
/** A consumer topology of another service, so that refusals below are 403s, never 404s. */
const owned = consumerTopology({
  service: 'access',
  consumer: 'owned',
  eventTypes: ['tenancy.tenant.provisioned.v1'],
  retryDelayMs: 1000,
});

beforeAll(async () => {
  rabbitmq = await startTestRabbitMq({ extraServices: ['sample'] });
  const outcome = await attempt('access', (channel) => declareConsumerTopology(channel, owned));
  if (outcome !== 'ok') throw new Error(`Declaring the access topology failed: ${outcome}`);
});

afterAll(async () => {
  await rabbitmq.stop();
});

/**
 * Runs `use` on a fresh channel of `user`. Resolves with 'ok', with 'refused' when the broker
 * closed the channel with 403 ACCESS_REFUSED, with 'precondition-failed' for 406 PRECONDITION_FAILED,
 * or with the error otherwise: a 404 (a missing queue or exchange) is no proof of a permission.
 */
async function attempt(
  user: string,
  use: (channel: ConfirmChannel) => Promise<unknown>,
): Promise<string> {
  const connection = await connect(rabbitmq.url(user));
  connection.on('error', () => undefined);
  try {
    const channel = await connection.createConfirmChannel();
    const closed = new Promise<string>((resolve) => {
      let code: unknown;
      channel.on('error', (error: unknown) => {
        code = (error as { code?: unknown }).code;
      });
      channel.on('close', () => {
        resolve(
          code === 403
            ? 'refused'
            : code === 406
              ? 'precondition-failed'
              : `closed ${String(code)}`,
        );
      });
    });
    const outcome = use(channel).then(
      () => 'ok',
      // The channel's close event carries the reply code; the call's own error only says it closed.
      () => closed,
    );
    return await Promise.race([outcome, closed]);
  } finally {
    await connection.close().catch(() => undefined);
  }
}

async function confirmPublish(
  channel: ConfirmChannel,
  exchange: string,
  routingKey: string,
  options: { userId?: string } = {},
  content: Buffer = Buffer.from('{}'),
): Promise<void> {
  channel.publish(exchange, routingKey, content, { persistent: true, ...options });
  await channel.waitForConfirms();
}

async function management(path: string): Promise<unknown> {
  const response = await fetch(`${rabbitmq.managementUrl}${path}`, {
    headers: { authorization: rabbitmq.managementAuthorization },
  });
  expect(response.status).toBe(200);
  return response.json();
}

describe('broker users', () => {
  it('lets a service declare its own consumer topology', async () => {
    const topology = consumerTopology({
      service: 'tenancy',
      consumer: `check-${randomUUID().slice(0, 8)}`,
      eventTypes: ['access.role.changed.v1'],
      retryDelayMs: 1000,
    });
    expect(await attempt('tenancy', (channel) => declareConsumerTopology(channel, topology))).toBe(
      'ok',
    );
  });

  it('lets a service publish its own event types and nothing else', async () => {
    expect(
      await attempt('tenancy', (channel) =>
        confirmPublish(channel, EVENTS_EXCHANGE, 'tenancy.tenant.provisioned.v1'),
      ),
    ).toBe('ok');
    expect(
      await attempt('tenancy', (channel) =>
        confirmPublish(channel, EVENTS_EXCHANGE, 'access.role.changed.v1'),
      ),
    ).toBe('refused');
    // The default exchange would put a message straight into any queue.
    expect(
      await attempt('tenancy', (channel) => confirmPublish(channel, '', 'access.anything')),
    ).toBe('refused');
    expect(
      await attempt('tenancy', (channel) => confirmPublish(channel, owned.directExchange, 'x')),
    ).toBe('refused');
  });

  it('refuses a message whose user id is not the publishing user', async () => {
    expect(
      await attempt('tenancy', (channel) =>
        confirmPublish(channel, EVENTS_EXCHANGE, 'tenancy.tenant.provisioned.v1', {
          userId: 'tenancy',
        }),
      ),
    ).toBe('ok');
    expect(
      await attempt('tenancy', (channel) =>
        confirmPublish(channel, EVENTS_EXCHANGE, 'tenancy.tenant.provisioned.v1', {
          userId: 'access',
        }),
      ),
    ).toBe('precondition-failed');
  });

  it('refuses a message over the size limit, and takes one at the limit', async () => {
    const publish = (bytes: number): Promise<string> =>
      attempt('tenancy', (channel) =>
        confirmPublish(
          channel,
          EVENTS_EXCHANGE,
          'tenancy.tenant.provisioned.v1',
          {},
          Buffer.alloc(bytes, 0x20),
        ),
      );
    expect(await publish(MAX_MESSAGE_BYTES)).toBe('ok');
    expect(await publish(MAX_MESSAGE_BYTES + 1)).toBe('precondition-failed');
  });

  it("refuses another service's queues and changes to the events exchange", async () => {
    expect(
      await attempt('tenancy', (channel) => channel.consume(owned.queue, () => undefined)),
    ).toBe('refused');
    expect(
      await attempt('tenancy', (channel) => channel.assertQueue('access.mine', { durable: true })),
    ).toBe('refused');
    expect(
      await attempt('tenancy', (channel) => channel.bindQueue(owned.queue, EVENTS_EXCHANGE, '#')),
    ).toBe('refused');
    expect(await attempt('tenancy', (channel) => channel.deleteExchange(EVENTS_EXCHANGE))).toBe(
      'refused',
    );
  });

  // Consumers trust the attempt and publisher headers on messages under their own user id only
  // because no other service can route into their exchange (docs/adr/0012).
  it("refuses every route into another service's exchange", async () => {
    expect(
      await attempt('tenancy', (channel) =>
        channel.assertQueue(`tenancy.dlx-${randomUUID().slice(0, 8)}`, {
          durable: true,
          arguments: { 'x-dead-letter-exchange': owned.directExchange },
        }),
      ),
    ).toBe('refused');
    expect(
      await attempt('tenancy', (channel) =>
        channel.assertExchange(`tenancy.ae-${randomUUID().slice(0, 8)}`, 'fanout', {
          durable: false,
          autoDelete: true,
          alternateExchange: owned.directExchange,
        }),
      ),
    ).toBe('refused');
    expect(
      await attempt('tenancy', async (channel) => {
        const source = `tenancy.e2e-${randomUUID().slice(0, 8)}`;
        await channel.assertExchange(source, 'fanout', { durable: false, autoDelete: true });
        await channel.bindExchange(owned.directExchange, source, '');
      }),
    ).toBe('refused');
  });

  it('gives service users no management tags and provisions extra services for tests', async () => {
    const users = usersSchema.parse(await management('/users'));
    const byName = new Map(users.map((user) => [user.name, user.tags]));
    for (const service of [
      'tenancy',
      'access',
      'entitlement',
      'audit',
      'notification',
      'billing',
      'sample',
    ]) {
      expect(byName.get(service)).toEqual([]);
    }
    expect(byName.get('admin')).toEqual(['administrator']);
  });

  // A provisioning run starts `rabbitmqctl`, an Erlang VM, 37 times (4 per service): 25 to 41
  // s in a full `test:integration` run with one service fewer, once over the 60 s default (Stage 28). The same work in beforeAll has
  // the hook's 180 s; this test gets the same limit.
  it(
    'provisions idempotently: a second run succeeds and the users still log in',
    { timeout: 180_000 },
    async () => {
      const again = await rabbitmq.provision();
      expect(again.exitCode, again.output).toBe(0);
      expect(
        await attempt('sample', (channel) =>
          confirmPublish(channel, EVENTS_EXCHANGE, 'sample.note.created.v1'),
        ),
      ).toBe('ok');
    },
  );
});

/** The management API's user list: name and tags (a list since RabbitMQ 3.9). */
const usersSchema = z.array(z.object({ name: z.string(), tags: z.array(z.string()) }));
