// `pnpm sentry:check` (docs/adr/0029): sends one test error to the Sentry project of the env file's
// SENTRY_DSN, with the values `pnpm web:dev` passes the web server (errorReportingEnv), and prints
// only whether Sentry accepted it. No value of the env file is printed.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeContext, ENV_FILE } from '../infra/compose.ts';
import { readEnvFile } from '../infra/env-file.ts';
import { sentryCheckEnv } from './web-env.ts';

const context = composeContext();
const dotenv = readEnvFile(path.join(context.root, ENV_FILE));
const cli = fileURLToPath(import.meta.resolve('@workspace/error-reporting/check-cli'));
const result = spawnSync(process.execPath, [cli], {
  env: sentryCheckEnv(process.env, dotenv),
  stdio: 'inherit',
});
process.exitCode = result.status ?? 1;
