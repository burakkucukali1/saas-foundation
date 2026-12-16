// `pnpm cli tenant create ...`: runs the tenancy service's provisioning CLI against the local
// infrastructure (provisioning-env.ts), after the tenancy migrations. Start the infrastructure first
// (`pnpm infra:up`); the owner step needs the access service running against it (docs/adr/0015).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { composeContext, ENV_FILE } from '../infra/compose.ts';
import { readEnvFile } from '../infra/env-file.ts';
import { findTenantDataServices, provisioningEnv } from './provisioning-env.ts';

const context = composeContext();
let env: NodeJS.ProcessEnv;
try {
  const dotenv = readEnvFile(path.join(context.root, ENV_FILE));
  env = {
    ...process.env,
    ...provisioningEnv(context, dotenv, findTenantDataServices(context.root)),
  };
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Cannot read the local environment.');
  process.exit(2);
}

const tenancy = path.join(context.root, 'services', 'tenancy');
// No shell: the operator's arguments reach the CLI as they are.
const migrate = spawnSync(process.execPath, [path.join(tenancy, 'src', 'migrate.ts')], {
  cwd: tenancy,
  env,
  stdio: 'inherit',
});
if (migrate.status !== 0) process.exit(migrate.status ?? 1);
const result = spawnSync(
  process.execPath,
  [path.join(tenancy, 'src', 'cli.ts'), ...process.argv.slice(2)],
  { cwd: tenancy, env, stdio: 'inherit' },
);
process.exit(result.status ?? 1);
