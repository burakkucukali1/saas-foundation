// `pnpm resend:check` (docs/adr/0048): the notification service's emails through the real Resend, with
// the key and the sender of the env file, to Resend's own test addresses only
// (services/notification/test-integration/resend-live.test.ts). Needs Docker. No value of the env
// file is printed.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { composeContext, ENV_FILE } from './compose.ts';
import { resendCheckEnv } from './email-provider.ts';
import { readEnvFile } from './env-file.ts';

const context = composeContext();
let env: Record<string, string | undefined>;
try {
  env = resendCheckEnv(process.env, readEnvFile(path.join(context.root, ENV_FILE)));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'The settings could not be read.');
  process.exit(1);
}
// A fixed command line (no user input), run through the shell so pnpm resolves on Windows too.
const result = spawnSync(
  'pnpm --filter @workspace/notification-service run test:integration resend-live',
  { cwd: context.root, env, stdio: 'inherit', shell: true },
);
process.exitCode = result.status ?? 1;
