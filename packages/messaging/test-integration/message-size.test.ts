import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBroker } from '../src/broker.ts';
import {
  DEAD_LETTER_REASON_HEADER,
  ORIGINAL_BYTES_HEADER,
  startConsumer,
} from '../src/consumer.ts';
import { MAX_MESSAGE_BYTES } from '../src/envelope.ts';
import { EVENTS_EXCHANGE } from '../src/topology.ts';
import {
  nextMessage,
  SERVICE,
  silentLogger,
  startEnvironment,
  type TestEnvironment,
} from './support/environment.ts';

// The consumer's own size check (docs/adr/0065), against a broker without the foundation's settings:
// with them, the broker refuses such a message first (broker-permissions.test.ts).

const TYPE = `${SERVICE}.widget.created.v1`;

let env: TestEnvironment;

beforeAll(async () => {
  env = await startEnvironment({ brokerSettings: false });
});

afterAll(async () => {
  await env.stop();
});

describe('a consumer of a broker without a size limit', () => {
  it('dead-letters a message over the limit without its body', async () => {
    let calls = 0;
    const consumer = startConsumer({
      pool: env.pool,
      broker: { url: env.rabbitmq.url(SERVICE) },
      logger: silentLogger,
      service: SERVICE,
      name: 'size',
      handlers: {
        [TYPE]: {
          process: () => {
            calls += 1;
            return Promise.resolve();
          },
        },
      },
    });
    const publisher = await connectBroker({ url: env.rabbitmq.url(SERVICE) });
    try {
      await consumer.ready;
      await publisher.publish(EVENTS_EXCHANGE, TYPE, Buffer.alloc(MAX_MESSAGE_BYTES + 1, 0x20), {
        messageId: randomUUID(),
        userId: SERVICE,
      });
      const dead = await nextMessage(env.adminChannel, `${SERVICE}.size.dlq`);
      expect(dead.content).toHaveLength(0);
      expect(dead.properties.headers).toMatchObject({
        [DEAD_LETTER_REASON_HEADER]: 'too-large',
        [ORIGINAL_BYTES_HEADER]: MAX_MESSAGE_BYTES + 1,
      });
      expect(calls).toBe(0);
    } finally {
      await publisher.close();
      await consumer.stop();
    }
  });
});
