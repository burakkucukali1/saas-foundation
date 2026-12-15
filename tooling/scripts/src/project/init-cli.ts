// `pnpm project:init --name <kebab-name> [--scope @kebab-scope]`
// Renames this copy of the foundation. Afterwards run `pnpm install` to refresh the lockfile.
import { parseArgs } from 'node:util';
import { applyRename, readConfig, validateConfig } from './names.ts';
import { repoRoot } from './repo-root.ts';

const { values } = parseArgs({
  options: { name: { type: 'string' }, scope: { type: 'string' } },
  strict: true,
});

const current = readConfig(repoRoot);
if (values.name === undefined) {
  console.error('Usage: pnpm project:init --name <kebab-name> [--scope @kebab-scope]');
  process.exit(1);
}
const target = validateConfig({ name: values.name, scope: values.scope ?? current.scope });

const changed = applyRename(repoRoot, current, target);
console.log(`Renamed "${current.name}" (${current.scope}) to "${target.name}" (${target.scope}).`);
console.log(`${changed.length} file(s) changed. Next: pnpm install && pnpm verify`);
