// Child process for server.test.ts: a server with signal handling and one slow route.
import { createLogger } from '@workspace/logger';
import { createHttpApp, startServer } from '../../src/index.ts';

const logger = createLogger({ name: 'signal-server' });
const app = createHttpApp({
  logger,
  routes: (router) => {
    router.get('/slow', async (_request, response) => {
      // The test sends SIGTERM only after this line, so the request is surely in flight.
      process.stdout.write('STARTED\n');
      await new Promise((resolve) => setTimeout(resolve, 300));
      response.json({ finished: true });
    });
  },
});

const running = await startServer({
  app,
  port: 0,
  host: '127.0.0.1',
  logger,
  signals: ['SIGTERM', 'SIGINT'],
  onShutdown: () => {
    logger.info('resources released');
    return Promise.resolve();
  },
});
process.stdout.write(`PORT=${String(running.port)}\n`);
