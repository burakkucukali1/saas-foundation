// An operator action for the web app's end-to-end tests (apps/web/e2e/notifications.spec.ts):
//   node tooling/scripts/src/web/e2e-operator.ts plan assign --tenant <tenant id> --plan <plan>
// It runs the entitlement service's own CLI with its app role, read from .env here, so the tests
// never hold a database password (docs/adr/0021). Local infrastructure only.
// Exit codes: 0 done, 1 failed, 2 refused (usage).
import path from 'node:path';
import { composeContext, ENV_FILE } from '../infra/compose.ts';
import { readEnvFile } from '../infra/env-file.ts';
import { assignE2ePlan, parseOperatorArgs, type OperatorCommand } from './e2e-fixtures.ts';

let command: OperatorCommand | undefined;
try {
  command = parseOperatorArgs(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Usage error.');
  process.exitCode = 2;
}
if (command !== undefined) {
  try {
    const context = composeContext();
    assignE2ePlan(context, readEnvFile(path.join(context.root, ENV_FILE)), command);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'The operator action failed.');
    process.exitCode = 1;
  }
}
