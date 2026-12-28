// `pnpm cli <action>`: the operator's actions on the local infrastructure (docs/adr/0038).
// `tenant create` runs the provisioning saga (../tenancy/provisioning-cli.ts); every other action
// calls the tenancy and entitlement services as the operator's own Keycloak client, so each one is
// attributable and audited. The services must be running (`pnpm web:dev`).
// Output: one JSON line on stdout. Exit codes: 0 done, 1 failed, 2 refused (usage or setup).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { composeContext, ENV_FILE } from '../infra/compose.ts';
import { readEnvFile } from '../infra/env-file.ts';
import { operatorApi, operatorToken } from './operator-api.ts';
import { OPERATOR_USAGE, parseOperatorArgs, type OperatorCommand } from './operator-args.ts';
import { runOperatorCommand } from './operator-run.ts';
import { operatorSettings, type OperatorSettings } from './operator-settings.ts';

const args = process.argv.slice(2);

function provision(): never {
  // No shell: the operator's arguments reach the CLI as they are.
  const result = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, '..', 'tenancy', 'provisioning-cli.ts'), ...args],
    { stdio: 'inherit' },
  );
  process.exit(result.status ?? 1);
}

function refuse(message: string): never {
  console.error(message);
  process.exit(2);
}

if (args[0] === 'tenant' && args[1] === 'create') provision();

let command: OperatorCommand;
let settings: OperatorSettings;
try {
  command = parseOperatorArgs(args);
} catch {
  refuse(OPERATOR_USAGE);
}
try {
  const context = composeContext();
  settings = operatorSettings(context, readEnvFile(path.join(context.root, ENV_FILE)));
} catch (error) {
  refuse(error instanceof Error ? error.message : 'Cannot read the local environment.');
}
try {
  const token = await operatorToken(settings.issuer, settings.clientSecret);
  const api = operatorApi({
    tenancyUrl: settings.tenancyUrl,
    entitlementUrl: settings.entitlementUrl,
    token,
  });
  console.log(JSON.stringify(await runOperatorCommand(command, api)));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'The operator action failed.');
  process.exitCode = 1;
}
