// Started as a child process by config.test.ts: behaves like a service's start-up.
import { z } from 'zod';
import { loadConfigOrExit, port } from '../../src/index.ts';

const config = loadConfigOrExit(
  z.object({
    HTTP_PORT: port(),
    DATABASE_PASSWORD: z.string().min(24),
  }),
);
process.stdout.write(`started on ${String(config.HTTP_PORT)}\n`);
