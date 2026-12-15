// `pnpm project:init --name <kebab-name> [--scope @kebab-scope] [--port-base <number>]`
// Renames this copy of the foundation. Afterwards run `pnpm install` to refresh the lockfile and
// `pnpm format`: new names change line widths, so Prettier may wrap lines differently.
import { parseArgs } from 'node:util';
import { applyRename, readConfig, validateConfig } from './names.ts';
import { repoRoot } from './repo-root.ts';

const { values } = parseArgs({
  options: {
    name: { type: 'string' },
    scope: { type: 'string' },
    'port-base': { type: 'string' },
  },
  strict: true,
});

const current = readConfig(repoRoot);
if (values.name === undefined) {
  console.error(
    'Usage: pnpm project:init --name <kebab-name> [--scope @kebab-scope] [--port-base <number>]',
  );
  process.exit(1);
}
const target = validateConfig({
  name: values.name,
  scope: values.scope ?? current.scope,
  portBase: values['port-base'] === undefined ? current.portBase : Number(values['port-base']),
});

const changed = applyRename(repoRoot, current, target);
console.log(
  `Renamed "${current.name}" (${current.scope}, ports from ${current.portBase}) to ` +
    `"${target.name}" (${target.scope}, ports from ${target.portBase}).`,
);
console.log(`${changed.length} file(s) changed. Next: pnpm install && pnpm format && pnpm verify`);
