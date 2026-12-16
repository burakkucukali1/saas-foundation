// `pnpm web:dev|web:start|web:e2e`: runs a script of apps/web with the environment of the local
// infrastructure (web-env.ts), after starting the services it calls (local-services.ts). For e2e it
// also provisions the fictional test tenants (e2e-fixtures.ts). Start the infrastructure first:
// `pnpm infra:up`.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { composeContext, ENV_FILE } from '../infra/compose.ts';
import { readEnvFile } from '../infra/env-file.ts';
import { provisionE2eTenants } from './e2e-fixtures.ts';
import { localServiceUrls, localTelemetryEnv, startLocalServices } from './local-services.ts';
import { e2eEnv, webEnv } from './web-env.ts';

/** Scripts of apps/web to run, in order, for each command. */
const SCRIPTS = { dev: ['dev'], start: ['build', 'start'], e2e: ['test:e2e'] } as const;

function isCommand(value: string | undefined): value is keyof typeof SCRIPTS {
  return value !== undefined && Object.hasOwn(SCRIPTS, value);
}

const command = process.argv[2];
if (!isCommand(command)) {
  console.error('Usage: web-cli.ts dev|start|e2e');
  process.exit(2);
}
const context = composeContext();
const dotenv = readEnvFile(path.join(context.root, ENV_FILE));
const env: Record<string, string | undefined> = {
  ...process.env,
  ...webEnv(context, dotenv),
  ...localServiceUrls(context),
  ...localTelemetryEnv('web', context),
  ...(command === 'e2e' ? e2eEnv(context, dotenv) : {}),
};

let status = 1;
try {
  const services = await startLocalServices(context, dotenv);
  // The observability test expects the request's trace to reach this consumer (apps/web/e2e).
  if (command === 'e2e' && services.names.includes('sample')) env['E2E_TRACE_CONSUMER'] = 'sample';
  const stop = (): void => {
    services.stop();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    if (command === 'e2e') await provisionE2eTenants(context, dotenv);
    console.log(`Web app: http://localhost:${String(context.ports.WEB_PORT)}`);
    // Fixed command lines (no user input), run through the shell so pnpm resolves on Windows too.
    const commandLine = SCRIPTS[command]
      .map((script) => `pnpm --filter @workspace/web run ${script}`)
      .join(' && ');
    const result = spawnSync(commandLine, {
      cwd: context.root,
      env,
      stdio: 'inherit',
      shell: true,
    });
    status = result.status ?? 1;
  } finally {
    stop();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
}
process.exit(status);
