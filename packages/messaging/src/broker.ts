import { connect, type ChannelModel, type ConfirmChannel, type Options } from 'amqplib';

// One broker connection with one confirm channel, used by the relay and by consumers. It does not
// reconnect by itself: its owner notices `closed` and opens a new one, so every reconnect also
// re-declares the topology and restarts consumption in one place.

export interface BrokerConnection {
  readonly channel: ConfirmChannel;
  /** Settles when the connection or the channel closes, for any reason. */
  readonly closed: Promise<void>;
  /** Publishes and waits for the broker's confirm; rejects on a nack, a closed channel or a timeout. */
  publish(
    exchange: string,
    routingKey: string,
    content: Buffer,
    options: Options.Publish,
  ): Promise<void>;
  close(): Promise<void>;
}

export interface BrokerOptions {
  /** `amqp://user:password@host:port/` or `amqps://…`. Carries a password: never log it. */
  readonly url: string;
  readonly connectTimeoutMs?: number;
  readonly confirmTimeoutMs?: number;
}

export class PublishTimeoutError extends Error {
  constructor() {
    super('The broker did not confirm the message in time.');
    this.name = 'PublishTimeoutError';
  }
}

/**
 * Heartbeats detect a dead broker or a dropped network path within about two intervals. amqplib takes
 * them from the URL's query; a value already in the URL wins.
 */
export function withHeartbeat(url: string, seconds = 15): string {
  const parsed = URL.parse(url);
  if (parsed === null || (parsed.protocol !== 'amqp:' && parsed.protocol !== 'amqps:')) {
    throw new Error('The broker URL must be an amqp:// or amqps:// URL.');
  }
  if (!parsed.searchParams.has('heartbeat')) parsed.searchParams.set('heartbeat', String(seconds));
  return parsed.href;
}

export async function connectBroker(options: BrokerOptions): Promise<BrokerConnection> {
  const confirmTimeoutMs = options.confirmTimeoutMs ?? 10_000;
  const model: ChannelModel = await connect(withHeartbeat(options.url), {
    timeout: options.connectTimeoutMs ?? 10_000,
    clientProperties: { connection_name: '@workspace/messaging' },
  });
  let channel: ConfirmChannel;
  try {
    channel = await model.createConfirmChannel();
  } catch (error) {
    await model.close().catch(() => undefined);
    throw error;
  }
  const closed = new Promise<void>((resolve) => {
    // Errors are followed by `close`; listening to them keeps them from crashing the process.
    model.on('error', () => undefined);
    channel.on('error', () => undefined);
    model.on('close', () => {
      resolve();
    });
    channel.on('close', () => {
      resolve();
    });
  });
  let isClosed = false;
  /** Confirms still awaited; failed when the connection closes, whatever amqplib does with them. */
  const pending = new Set<(error: Error) => void>();
  void closed.then(() => {
    isClosed = true;
    for (const fail of pending) fail(new Error('The broker connection closed before the confirm.'));
  });

  return {
    channel,
    closed,
    publish(exchange, routingKey, content, publishOptions) {
      return new Promise<void>((resolve, reject) => {
        if (isClosed) {
          reject(new Error('The broker connection is closed.'));
          return;
        }
        let settled = false;
        const settle = (error: unknown): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          pending.delete(settle);
          if (error === null || error === undefined) resolve();
          else
            reject(error instanceof Error ? error : new Error('The broker refused the message.'));
        };
        const timer = setTimeout(() => {
          settle(new PublishTimeoutError());
        }, confirmTimeoutMs);
        pending.add(settle);
        try {
          channel.publish(exchange, routingKey, content, publishOptions, settle);
        } catch (error) {
          settle(error ?? new Error('Publishing failed.'));
        }
      });
    },
    async close() {
      if (isClosed) return;
      await model.close().catch(() => undefined);
    },
  };
}
