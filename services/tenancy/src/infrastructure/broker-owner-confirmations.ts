// The access service's answers to membership events (docs/adr/0013, 0015): `access.membership.applied.v1`
// names the event it applied. The provisioner listens on an exclusive queue of its own, bound before
// it publishes anything, so no answer is missed. The queue is temporary and has no inbox: an answer
// only ends a wait, and a duplicate changes nothing.
import { randomUUID } from 'node:crypto';
import { ACCESS_EVENTS, membershipAppliedPayload } from '@workspace/contracts';
import type { Logger } from '@workspace/logger';
import { EVENTS_EXCHANGE, parseEnvelope } from '@workspace/messaging';
import { connect, type ConsumeMessage } from 'amqplib';
import { OwnerNotConfirmedError, type OwnerConfirmations } from '../application/provisioning.ts';

/** Only answers the access service published count: RabbitMQ checks the user id (docs/adr/0012). */
const PUBLISHER = 'access';

export interface BrokerOwnerConfirmations extends OwnerConfirmations {
  close(): Promise<void>;
}

export interface OwnerConfirmationOptions {
  /** The tenancy service's broker user. Carries a password: never log it. */
  readonly url: string;
  readonly timeoutMs: number;
  readonly logger: Logger;
}

export async function brokerOwnerConfirmations(
  options: OwnerConfirmationOptions,
): Promise<BrokerOwnerConfirmations> {
  const { timeoutMs, logger } = options;
  const connection = await connect(options.url);
  const confirmed = new Set<string>();
  const waiting = new Map<string, () => void>();

  function receive(message: ConsumeMessage | null): void {
    if (message === null) return;
    if (message.properties.userId !== PUBLISHER) {
      logger.warn(
        { publisher: message.properties.userId as unknown },
        'answer ignored: not from access',
      );
      return;
    }
    try {
      const envelope = parseEnvelope(message.content);
      if (envelope.type !== ACCESS_EVENTS.membershipApplied) return;
      const { requestId } = membershipAppliedPayload.parse(envelope.payload);
      confirmed.add(requestId);
      waiting.get(requestId)?.();
    } catch (error) {
      logger.warn({ err: error }, 'answer ignored: not a valid membership answer');
    }
  }

  try {
    const channel = await connection.createChannel();
    // Its name is in the tenancy service's own namespace, the only one its broker user may declare.
    const { queue } = await channel.assertQueue(`tenancy.provisioning-replies.${randomUUID()}`, {
      exclusive: true,
      durable: false,
      autoDelete: true,
    });
    await channel.bindQueue(queue, EVENTS_EXCHANGE, ACCESS_EVENTS.membershipApplied);
    await channel.consume(queue, receive, { noAck: true });
  } catch (error) {
    await connection.close().catch(() => undefined);
    throw error;
  }

  return {
    waitFor(requestId) {
      if (confirmed.has(requestId)) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(requestId);
          reject(new OwnerNotConfirmedError(timeoutMs));
        }, timeoutMs);
        waiting.set(requestId, () => {
          clearTimeout(timer);
          waiting.delete(requestId);
          resolve();
        });
      });
    },
    async close() {
      await connection.close();
    },
  };
}
