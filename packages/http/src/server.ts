import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Logger } from '@workspace/logger';
import type { Express } from 'express';

export interface StartServerOptions {
  readonly app: Express;
  readonly port: number;
  /** Interface to listen on; all interfaces by default (containers). */
  readonly host?: string;
  readonly logger: Logger;
  /** How long in-flight requests may run after shutdown starts; 10 000 ms by default. */
  readonly shutdownTimeoutMs?: number;
  /** Releases the service's resources (pool, telemetry) after the server has closed. */
  readonly onShutdown?: () => Promise<void>;
  /**
   * Signals that start a graceful shutdown and then end the process. None by default, so tests can
   * start servers freely; services pass ['SIGTERM', 'SIGINT'].
   */
  readonly signals?: readonly NodeJS.Signals[];
  /** Overrides of SERVER_TIMEOUTS, for a service with different needs (and for tests). */
  readonly timeouts?: Partial<ServerTimeouts>;
}

export interface ServerTimeouts {
  readonly headersTimeoutMs: number;
  readonly requestTimeoutMs: number;
  readonly keepAliveTimeoutMs: number;
  /** How often Node checks the two limits above; they can be overrun by up to this much. */
  readonly connectionsCheckingIntervalMs: number;
}

export interface RunningServer {
  readonly server: Server;
  readonly port: number;
  /** Stops accepting connections, lets in-flight requests finish (up to the time limit), then runs onShutdown. Idempotent. */
  shutdown(reason: string): Promise<void>;
}

/**
 * Time limits against slow clients. Headers must arrive within 10 s and a whole request within 30 s
 * (Node's defaults are 60 s and 5 min). Idle keep-alive connections close after 5 s; a load balancer
 * in front must use a shorter idle timeout. Node checks the header and request limits only every
 * `connectionsCheckingInterval` (30 s by default), so it is lowered to 1 s; without that a 10 s header
 * limit was measured to be overrun by seconds.
 */
export const SERVER_TIMEOUTS: ServerTimeouts = {
  headersTimeoutMs: 10_000,
  requestTimeoutMs: 30_000,
  keepAliveTimeoutMs: 5_000,
  connectionsCheckingIntervalMs: 1_000,
};

/** Starts the HTTP server for an app, with time limits and graceful shutdown. */
export async function startServer(options: StartServerOptions): Promise<RunningServer> {
  const timeouts = { ...SERVER_TIMEOUTS, ...options.timeouts };
  const server = createServer(
    {
      headersTimeout: timeouts.headersTimeoutMs,
      requestTimeout: timeouts.requestTimeoutMs,
      keepAliveTimeout: timeouts.keepAliveTimeoutMs,
      connectionsCheckingInterval: timeouts.connectionsCheckingIntervalMs,
    },
    options.app,
  );
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 10_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  options.logger.info({ port }, 'server listening');

  let shuttingDown: Promise<void> | undefined;
  function shutdown(reason: string): Promise<void> {
    shuttingDown ??= (async () => {
      options.logger.info({ reason }, 'shutting down');
      const closed = new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      // Keep-alive connections without a request in flight would hold close() open.
      server.closeIdleConnections();
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          resolve('timeout');
        }, shutdownTimeoutMs);
      });
      const outcome = await Promise.race([closed.then(() => 'closed' as const), timedOut]);
      clearTimeout(timer);
      if (outcome === 'timeout') {
        options.logger.warn(
          { timeoutMs: shutdownTimeoutMs },
          'requests still running at the shutdown time limit; closing their connections',
        );
        server.closeAllConnections();
        await closed;
      }
      await options.onShutdown?.();
      options.logger.info('shutdown complete');
    })();
    return shuttingDown;
  }

  for (const signal of options.signals ?? []) {
    process.once(signal, () => {
      // A second signal ends the process at once.
      process.once(signal, () => process.exit(1));
      shutdown(signal).then(
        () => process.exit(0),
        (error: unknown) => {
          options.logger.error({ err: error }, 'shutdown failed');
          process.exit(1);
        },
      );
    });
  }

  return { server, port, shutdown };
}
