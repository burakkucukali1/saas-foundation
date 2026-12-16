import type { Channel } from 'amqplib';
import { EVENT_TYPE } from './envelope.ts';

// Broker topology (docs/adr/0012). One topic exchange, `events`, declared by provisioning
// (infra/rabbitmq): services may publish to it and bind to it, never change or delete it. Everything
// else belongs to one service and is named `<service>.…`, which is what its broker user may configure.
//
//   events (topic) ──<event type>──> <service>.<consumer>          main queue
//   <service>.direct (direct) ──<queue>.retry──> <service>.<consumer>.retry   waits, then back
//                              ──<queue>──────> <service>.<consumer>          (after the delay)
//                              ──<queue>.dlq──> <service>.<consumer>.dlq      poison messages
//
// Retries are counted by the consumer (header x-attempt), not by the broker: RabbitMQ 4 does not count
// a nack with requeue towards a quorum queue's delivery limit. The delivery limit still catches a
// message that crashes the consumer before it can decide (the channel closes with the message unacked).

export const EVENTS_EXCHANGE = 'events';

/** Service names: the same rule as databases and `pnpm service:new` (docs/adr/0007). */
export const SERVICE_NAME = /^[a-z][a-z0-9]{1,29}$/;
/** Consumer names within a service. */
export const CONSUMER_NAME = /^[a-z][a-z0-9-]{0,62}$/;

/**
 * A service connects as its own broker user, named like the service (infra/rabbitmq/provision.sh):
 * the broker validates the `user_id` of what it publishes against that user, and consumers trust a
 * publisher only through it. Refuses a URL with another user, before anything is sent.
 */
export function assertBrokerUser(url: string, service: string): void {
  const parsed = URL.parse(url);
  const user = parsed === null ? '' : decodeURIComponent(parsed.username);
  if (user !== service) {
    throw new Error(`The broker URL must use the broker user of the service ${service}.`);
  }
}

/** Deliveries without a decision (consumer crashed or lost its channel) before the broker gives up. */
export const DELIVERY_LIMIT = 20;

/** Quorum queues; at-least-once dead-lettering needs reject-publish overflow (RabbitMQ docs). */
const AT_LEAST_ONCE_DEAD_LETTERING = {
  'x-dead-letter-strategy': 'at-least-once',
  'x-overflow': 'reject-publish',
} as const;

export interface ConsumerTopology {
  readonly directExchange: string;
  readonly queue: string;
  readonly retryQueue: string;
  readonly deadLetterQueue: string;
  readonly eventTypes: readonly string[];
  readonly retryDelayMs: number;
}

export function consumerTopology(options: {
  readonly service: string;
  readonly consumer: string;
  readonly eventTypes: readonly string[];
  readonly retryDelayMs: number;
}): ConsumerTopology {
  const { service, consumer, eventTypes, retryDelayMs } = options;
  if (!SERVICE_NAME.test(service)) throw new Error(`Invalid service name: ${service}`);
  if (!CONSUMER_NAME.test(consumer)) throw new Error(`Invalid consumer name: ${consumer}`);
  if (eventTypes.length === 0) throw new Error(`Consumer ${consumer} handles no event types.`);
  const invalid = eventTypes.filter((type) => !EVENT_TYPE.test(type));
  if (invalid.length > 0) throw new Error(`Invalid event types: ${invalid.join(', ')}`);
  if (!Number.isInteger(retryDelayMs) || retryDelayMs < 1 || retryDelayMs > 3_600_000) {
    throw new Error('retryDelayMs must be an integer between 1 and 3600000.');
  }
  const queue = `${service}.${consumer}`;
  return {
    directExchange: `${service}.direct`,
    queue,
    retryQueue: `${queue}.retry`,
    deadLetterQueue: `${queue}.dlq`,
    eventTypes: [...new Set(eventTypes)].sort(),
    retryDelayMs,
  };
}

/**
 * Declares the consumer's exchange, queues and bindings; idempotent. Queue arguments cannot change
 * once a queue exists (the broker refuses the declaration): a different retry delay needs a new
 * consumer name or a broker policy. Bindings of event types no longer handled stay until removed;
 * their messages go to the dead-letter queue.
 */
export async function declareConsumerTopology(
  channel: Channel,
  topology: ConsumerTopology,
): Promise<void> {
  const { directExchange, queue, retryQueue, deadLetterQueue } = topology;
  await channel.checkExchange(EVENTS_EXCHANGE);
  await channel.assertExchange(directExchange, 'direct', { durable: true });

  await channel.assertQueue(deadLetterQueue, {
    durable: true,
    arguments: { 'x-queue-type': 'quorum' },
  });
  await channel.bindQueue(deadLetterQueue, directExchange, deadLetterQueue);

  await channel.assertQueue(queue, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-delivery-limit': DELIVERY_LIMIT,
      'x-dead-letter-exchange': directExchange,
      'x-dead-letter-routing-key': deadLetterQueue,
      ...AT_LEAST_ONCE_DEAD_LETTERING,
    },
  });
  await channel.bindQueue(queue, directExchange, queue);

  await channel.assertQueue(retryQueue, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-message-ttl': topology.retryDelayMs,
      'x-dead-letter-exchange': directExchange,
      'x-dead-letter-routing-key': queue,
      ...AT_LEAST_ONCE_DEAD_LETTERING,
    },
  });
  await channel.bindQueue(retryQueue, directExchange, retryQueue);

  for (const type of topology.eventTypes) {
    await channel.bindQueue(queue, EVENTS_EXCHANGE, type);
  }
}
