// `pnpm web:dev|web:start|web:e2e`: runs a script of apps/web with the environment of the local
// infrastructure (web-env.ts). Start the infrastructure first: `pnpm infra:up`.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { composeContext, ENV_FILE } from '../infra/compose.ts';
import { readEnvFile } from '../infra/env-file.ts';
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
const env = {
  ...process.env,
  ...webEnv(context, dotenv),
  ...(command === 'e2e' ? e2eEnv(dotenv) : {}),
};
console.log(`Web app: http://localhost:${context.ports.WEB_PORT}`);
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
process.exit(result.status ?? 1);
