import { randomUUID } from 'node:crypto';
import { ACCESS_EVENTS } from '@workspace/contracts';
import { createLogger } from '@workspace/logger';
import { EVENTS_EXCHANGE } from '@workspace/messaging';
import { startTestRabbitMq, type TestRabbitMq } from '@workspace/testing';
import { connect } from 'amqplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OwnerNotConfirmedError } from '../src/application/provisioning.ts';
import { SERVICE_NAME } from '../src/config.ts';
import {
  brokerOwnerConfirmations,
  type BrokerOwnerConfirmations,
} from '../src/infrastructure/broker-owner-confirmations.ts';

// The provisioner's wait for the access service's answer (docs/adr/0015), against a real broker:
// only answers that RabbitMQ marks as published by the `access` user count.

const logger = createLogger({ name: 'owner-confirmations-it', level: 'silent' });
const TENANT = '5e5e5e5e-0000-4000-8000-00000000005e';
const TIMEOUT_MS = 1500;

let rabbitmq: TestRabbitMq | undefined;
let confirmations: BrokerOwnerConfirmations | undefined;

function broker(): TestRabbitMq {
  if (rabbitmq === undefined) throw new Error('RabbitMQ did not start');
  return rabbitmq;
}
function waiter(): BrokerOwnerConfirmations {
  if (confirmations === undefined) throw new Error('not listening');
  return confirmations;
}

function answer(requestId: string, payload: unknown = { subject: 'user-ada', requestId }) {
  const id = randomUUID();
  return {
    id,
    body: Buffer.from(
      JSON.stringify({
        id,
        type: ACCESS_EVENTS.membershipApplied,
        tenantId: TENANT,
        correlationId: 'confirm-it',
        occurredAt: new Date().toISOString(),
        payload,
      }),
    ),
  };
}

/** Publishes as the access service does: its own user, its own routing key, on `events`. */
async function answerAsAccess(requestId: string, payload?: unknown): Promise<void> {
  const connection = await connect(broker().url('access'));
  try {
    const channel = await connection.createConfirmChannel();
    const { id, body } = answer(requestId, payload);
    channel.publish(EVENTS_EXCHANGE, ACCESS_EVENTS.membershipApplied, body, {
      userId: 'access',
      messageId: id,
    });
    await channel.waitForConfirms();
  } finally {
    await connection.close();
  }
}

/**
 * Another service cannot publish `access.*` on `events`, but it can route that key there through an
 * exchange of its own, under its own user id (docs/adr/0012).
 */
async function forgeAsAudit(requestId: string): Promise<void> {
  const connection = await connect(broker().url('audit'));
  try {
    const channel = await connection.createConfirmChannel();
    await channel.assertExchange('audit.forge', 'fanout', { durable: false, autoDelete: true });
    await channel.bindExchange(EVENTS_EXCHANGE, 'audit.forge', '');
    const { id, body } = answer(requestId);
    channel.publish('audit.forge', ACCESS_EVENTS.membershipApplied, body, {
      userId: 'audit',
      messageId: id,
    });
    await channel.waitForConfirms();
    await channel.unbindExchange(EVENTS_EXCHANGE, 'audit.forge', '');
  } finally {
    await connection.close();
  }
}

beforeAll(async () => {
  rabbitmq = await startTestRabbitMq();
  confirmations = await brokerOwnerConfirmations({
    url: rabbitmq.url(SERVICE_NAME),
    timeoutMs: TIMEOUT_MS,
    logger,
  });
});

afterAll(async () => {
  await confirmations?.close();
  await rabbitmq?.stop();
});

describe("waiting for the access service's answer", () => {
  it('ends when the access service answers the request', async () => {
    const requestId = randomUUID();
    const waiting = waiter().waitFor(requestId);
    await answerAsAccess(requestId);
    await expect(waiting).resolves.toBeUndefined();
  });

  it('ends for an answer published before the wait started', async () => {
    const requestId = randomUUID();
    await answerAsAccess(requestId);
    await expect(waiter().waitFor(requestId)).resolves.toBeUndefined();
  });

  it('ignores an answer that another service forged, and times out', async () => {
    const requestId = randomUUID();
    const waiting = waiter().waitFor(requestId);
    await forgeAsAudit(requestId);
    await expect(waiting).rejects.toBeInstanceOf(OwnerNotConfirmedError);
    // The same answer from access is accepted afterwards.
    const again = waiter().waitFor(requestId);
    await answerAsAccess(requestId);
    await expect(again).resolves.toBeUndefined();
  });

  it('leaves no connection and no queue behind, however often it is opened and closed', async () => {
    const count = async (resource: string): Promise<number> => {
      const response = await fetch(`${broker().managementUrl}/${resource}`, {
        headers: { authorization: broker().managementAuthorization },
      });
      const items = (await response.json()) as { name?: string; user?: string }[];
      return items.filter((item) =>
        resource === 'queues'
          ? item.name?.startsWith('tenancy.provisioning-replies.')
          : item.user === SERVICE_NAME,
      ).length;
    };
    // The management API lags a few seconds behind the broker, so it is seen to count them first.
    const settles = async (expected: number): Promise<void> => {
      for (const resource of ['queues', 'connections']) {
        await expect.poll(() => count(resource), { timeout: 15_000, interval: 250 }).toBe(expected);
      }
    };
    // Each self-service request opens one of its own (docs/adr/0039); this file listens with one.
    for (let round = 0; round < 5; round += 1) {
      const opened = await Promise.all(
        Array.from({ length: 5 }, () =>
          brokerOwnerConfirmations({
            url: broker().url(SERVICE_NAME),
            timeoutMs: TIMEOUT_MS,
            logger,
          }),
        ),
      );
      const requestId = randomUUID();
      const waiting = opened.map((each) => each.waitFor(requestId));
      await answerAsAccess(requestId);
      await Promise.all(waiting);
      if (round === 4) await settles(6);
      await Promise.all(opened.map((each) => each.close()));
    }
    await settles(1);
  }, 60_000);

  it('ignores an answer with an invalid payload, and an answer to another request', async () => {
    const requestId = randomUUID();
    const waiting = waiter().waitFor(requestId);
    await answerAsAccess(requestId, { subject: 'user-ada', requestId: 'not-a-uuid' });
    await answerAsAccess(randomUUID());
    await expect(waiting).rejects.toThrow(
      `The access service did not confirm the owner within ${String(TIMEOUT_MS)} ms.`,
    );
  });
});
