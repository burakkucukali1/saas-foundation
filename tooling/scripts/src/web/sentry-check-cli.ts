// `pnpm sentry:check` (docs/adr/0029): sends one test error to the Sentry project of the env file's
// SENTRY_DSN, with the values `pnpm web:dev` passes the web server (errorReportingEnv), and prints
// only whether Sentry accepted it. No value of the env file is printed.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { composeContext, ENV_FILE } from '../infra/compose.ts';
import { readEnvFile } from '../infra/env-file.ts';
import { ERROR_REPORTING_KEYS, errorReportingEnv } from './web-env.ts';

const context = composeContext();
const dotenv = readEnvFile(path.join(context.root, ENV_FILE));
const shell = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !(ERROR_REPORTING_KEYS as readonly string[]).includes(key),
  ),
);
const result = spawnSync(
  process.execPath,
  [path.join(context.root, 'packages', 'error-reporting', 'src', 'check-cli.ts')],
  { env: { ...shell, ...errorReportingEnv(dotenv) }, stdio: 'inherit' },
);
process.exitCode = result.status ?? 1;
