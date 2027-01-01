// `pnpm service:new <name> [--example]`: creates services/<name> (or examples/<name>) from
// tooling/service-template, formats it, and lists the remaining manual steps.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { repoRoot } from '../project/repo-root.ts';
import { CATALOG_FILE, updateCatalog, withServicePermissions } from './catalog.ts';
import { addPermissionMessages, MESSAGES_DIR } from './permission-messages.ts';
import { generateService, type ServiceLocation, workspaceVersion } from './template.ts';

const args = process.argv.slice(2);
const name = args.find((arg) => !arg.startsWith('--'));
const unknown = args.filter((arg) => arg.startsWith('--') && arg !== '--example');
if (name === undefined || unknown.length > 0) {
  console.error('Usage: pnpm service:new <name> [--example]');
  process.exit(1);
}
const location: ServiceLocation = args.includes('--example') ? 'examples' : 'services';

try {
  // A new service joins the workspace's version (docs/adr/0018).
  const dir = generateService(repoRoot, { name, location, version: workspaceVersion(repoRoot) });
  // Placeholders change line widths; format the result like the rest of the repository.
  // Prettier's own script with this Node, without a shell (no argument concatenation).
  const prettierBin = path.join(repoRoot, 'node_modules', 'prettier', 'bin', 'prettier.cjs');
  const prettier = spawnSync(
    process.execPath,
    [prettierBin, '--write', '--log-level', 'warn', dir],
    { cwd: repoRoot, stdio: 'inherit' },
  );
  if (prettier.status !== 0) throw new Error(`prettier failed for ${dir}`);
  // Its operations need their permissions in the catalog, or the service refuses to start.
  const catalogChanged = updateCatalog(repoRoot, (source) => withServicePermissions(source, name));
  // And their words, which the role form shows (docs/adr/0060).
  const messagesChanged = addPermissionMessages(repoRoot, name).length > 0;
  console.log(`Created ${dir} (@workspace/${name}-service).
${catalogChanged ? `Added ${name}.notes.read and ${name}.notes.write to ${CATALOG_FILE}.\n` : ''}${messagesChanged ? `Added their labels to ${MESSAGES_DIR}.\n` : ''}
Next steps:
- pnpm install
- Replace the notes slice (domain, application, infrastructure, presentation, migrations) with the
  service's own; then pnpm --filter @workspace/${name}-service openapi. Keep the service's
  permissions in ${CATALOG_FILE} (between "// ${name}:begin" and "// ${name}:end") in step,
  and their labels in every file of ${MESSAGES_DIR} ("permissions")
- Access: set OIDC_ISSUER and ACCESS_URL (the access service) for the service; it requires a
  token and asks the access service for every operation (docs/adr/0013)
- Database: add ${name} to SERVICES in infra/postgres/init/10-service-databases.sh and its
  ${name.toUpperCase()}_MIGRATOR_PASSWORD / ${name.toUpperCase()}_APP_PASSWORD to infra/compose.yaml and
  .env.example (unless it is already provisioned)
- Broker: add ${name} to SERVICES in infra/rabbitmq/provision.sh and RABBITMQ_${name.toUpperCase()}_PASSWORD
  to the rabbitmq service in infra/compose.yaml and to .env.example (unless it is already provisioned);
  the service's RABBITMQ_URL uses the user ${name}
- Then pnpm env:init and pnpm infra:provision
- Local runs (optional): add it to LOCAL_SERVICES in tooling/scripts/src/web/local-services.ts with
  a port in tooling/scripts/src/infra/ports.ts, so pnpm web:dev|web:e2e start it (docs/adr/0017)
- pnpm verify, pnpm test:integration`);
} catch (error) {
  console.error(`service:new failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
