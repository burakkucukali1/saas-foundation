import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import path from 'node:path';
import { createLogger, type Logger } from '@workspace/logger';
import { describe, expect, it } from 'vitest';
import { createHttpApp, SERVER_TIMEOUTS, startServer } from '../src/index.ts';

function capture(): { logger: Logger; messages: () => string[] } {
  const lines: string[] = [];
  return {
    logger: createLogger({
      name: 'server-test',
      destination: { write: (line: string) => lines.push(line) },
    }),
    messages: () => lines.map((line) => String((JSON.parse(line) as { msg: unknown }).msg)),
  };
}

/** An app whose /slow route answers after `delayMs`, and reports when it started. */
function slowApp(logger: Logger, delayMs: number, started: () => void) {
  return createHttpApp({
    logger,
    routes: (router) => {
      router.get('/slow', async (_request, response) => {
        started();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delayMs);
          // No timer left behind when shutdown closes the connection first.
          response.once('close', () => {
            clearTimeout(timer);
            resolve();
          });
        });
        if (!response.headersSent && !response.writableEnded) response.json({ finished: true });
      });
    },
  });
}

describe('startServer', () => {
  it('applies the time limits against slow clients', async () => {
    const { logger } = capture();
    const running = await startServer({
      app: createHttpApp({ logger, routes: () => undefined }),
      port: 0,
      host: '127.0.0.1',
      logger,
    });
    try {
      expect(running.server.headersTimeout).toBe(SERVER_TIMEOUTS.headersTimeoutMs);
      expect(running.server.requestTimeout).toBe(SERVER_TIMEOUTS.requestTimeoutMs);
      expect(running.server.keepAliveTimeout).toBe(SERVER_TIMEOUTS.keepAliveTimeoutMs);
    } finally {
      await running.shutdown('test');
    }
  });

  it('answers 408 to a client that sends its headers too slowly, close to the limit', async () => {
    const { logger } = capture();
    const running = await startServer({
      app: createHttpApp({ logger, routes: () => undefined }),
      port: 0,
      host: '127.0.0.1',
      logger,
      // Same checking interval relative to the limit as the defaults would allow (1 s vs 10 s).
      timeouts: {
        headersTimeoutMs: 300,
        requestTimeoutMs: 1_000,
        connectionsCheckingIntervalMs: 50,
      },
    });
    try {
      const before = Date.now();
      const answer = await new Promise<string>((resolve, reject) => {
        const socket = connect(running.port, '127.0.0.1', () => {
          socket.write('GET /health/live HTTP/1.1\r\nHost: test\r\n'); // headers never finish
        });
        let received = '';
        socket.on('data', (chunk: Buffer) => (received += chunk.toString()));
        socket.on('close', () => {
          resolve(received);
        });
        socket.on('error', reject);
      });
      expect(answer).toMatch(/^HTTP\/1\.1 408/);
      expect(Date.now() - before).toBeLessThan(1_500);
    } finally {
      await running.shutdown('test');
    }
  });

  it('lets an in-flight request finish, refuses new connections, then releases resources', async () => {
    const { logger, messages } = capture();
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const order: string[] = [];
    const running = await startServer({
      app: slowApp(logger, 200, markStarted),
      port: 0,
      host: '127.0.0.1',
      logger,
      onShutdown: () => {
        order.push('onShutdown');
        return Promise.resolve();
      },
    });
    const base = `http://127.0.0.1:${String(running.port)}`;

    const inFlight = fetch(`${base}/slow`).then(async (response) => {
      order.push('response');
      return await response.json();
    });
    await started;
    const shutdown = running.shutdown('test');
    await expect(fetch(`${base}/health/live`)).rejects.toThrow();
    expect(await inFlight).toEqual({ finished: true });
    await shutdown;

    expect(order).toEqual(['response', 'onShutdown']);
    expect(messages()).toEqual(
      expect.arrayContaining(['server listening', 'shutting down', 'shutdown complete']),
    );
    // Idempotent: a second call waits for the same shutdown.
    await expect(running.shutdown('again')).resolves.toBeUndefined();
    expect(order).toEqual(['response', 'onShutdown']);
  });

  it('closes requests still running at the time limit', async () => {
    const { logger, messages } = capture();
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const running = await startServer({
      app: slowApp(logger, 5_000, markStarted),
      port: 0,
      host: '127.0.0.1',
      logger,
      shutdownTimeoutMs: 100,
      onShutdown: () => {
        released = true;
        return Promise.resolve();
      },
    });
    let released = false;
    const inFlight = fetch(`http://127.0.0.1:${String(running.port)}/slow`);
    await started;
    const before = Date.now();
    await running.shutdown('test');
    expect(Date.now() - before).toBeLessThan(2_000);
    await expect(inFlight).rejects.toThrow();
    expect(released).toBe(true);
    expect(messages()).toContain(
      'requests still running at the shutdown time limit; closing their connections',
    );
  });

  it('reports a failing release of resources to the caller', async () => {
    const { logger } = capture();
    const running = await startServer({
      app: createHttpApp({ logger, routes: () => undefined }),
      port: 0,
      host: '127.0.0.1',
      logger,
      onShutdown: () => Promise.reject(new Error('pool did not close')),
    });
    await expect(running.shutdown('test')).rejects.toThrow('pool did not close');
  });

  it('fails clearly when the port is taken', async () => {
    const { logger } = capture();
    const first = await startServer({
      app: createHttpApp({ logger, routes: () => undefined }),
      port: 0,
      host: '127.0.0.1',
      logger,
    });
    try {
      await expect(
        startServer({
          app: createHttpApp({ logger, routes: () => undefined }),
          port: first.port,
          host: '127.0.0.1',
          logger,
        }),
      ).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally {
      await first.shutdown('test');
    }
  });
});

// Windows cannot deliver SIGTERM to a child process (kill() ends it at once); CI runs this on Linux.
describe.skipIf(process.platform === 'win32')('startServer with signals', () => {
  it(
    'finishes the in-flight request on SIGTERM and exits with code 0',
    { timeout: 20_000 },
    async () => {
      const child = spawn(
        process.execPath,
        [path.join(import.meta.dirname, 'fixtures', 'signal-server.ts')],
        { stdio: ['ignore', 'pipe', 'inherit'] },
      );
      let output = '';
      const port = await new Promise<string>((resolve, reject) => {
        child.stdout.on('data', (chunk: Buffer) => {
          output += chunk.toString();
          const match = /PORT=(\d+)/.exec(output);
          if (match?.[1] !== undefined) resolve(match[1]);
        });
        child.once('exit', () => {
          reject(new Error(`server exited early:\n${output}`));
        });
      });
      const exited = new Promise<number | null>((resolve) => {
        child.once('exit', (code) => {
          resolve(code);
        });
      });

      const requestStarted = new Promise<void>((resolve) => {
        child.stdout.on('data', () => {
          if (output.includes('STARTED')) resolve();
        });
      });
      const inFlight = fetch(`http://127.0.0.1:${port}/slow`);
      await requestStarted;
      child.kill('SIGTERM');

      expect(await (await inFlight).json()).toEqual({ finished: true });
      expect(await exited).toBe(0);
      expect(output).toContain('resources released');
      expect(output).toContain('shutdown complete');
    },
  );
});
