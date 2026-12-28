// `pnpm project:init --name <kebab-name> [--scope @kebab-scope] [--display-name "<Name>"] [--port-base <number>]`
// Renames this copy of the foundation. Afterwards run `pnpm install` to refresh the lockfile and
// `pnpm format`: new names change line widths, so Prettier may wrap lines differently.
import { parseArgs } from 'node:util';
import { applyRename, readConfig, reservedNameProblem, targetConfig } from './names.ts';
import { repoRoot } from './repo-root.ts';

const USAGE =
  'Usage: pnpm project:init --name <kebab-name> [--scope @kebab-scope] [--display-name "<Name>"] [--port-base <number>]';

const { values } = parseArgs({
  options: {
    name: { type: 'string' },
    scope: { type: 'string' },
    'display-name': { type: 'string' },
    'port-base': { type: 'string' },
  },
  strict: true,
});

const current = readConfig(repoRoot);
if (values.name === undefined) {
  console.error(USAGE);
  process.exit(1);
}
const target = targetConfig(current, {
  name: values.name,
  scope: values.scope,
  displayName: values['display-name'],
  portBase: values['port-base'],
});

// A name taken before these checks existed is renamed all the same, with a warning.
const currentProblem = reservedNameProblem(repoRoot, current.name);
if (currentProblem !== undefined) {
  console.warn(
    `Note: the current name is risky to rename from: ${currentProblem}. Check the result.`,
  );
}
const reserved = reservedNameProblem(repoRoot, target.name);
if (reserved !== undefined) {
  console.error(`Choose another name: ${reserved} (docs/adr/0032).`);
  process.exit(1);
}
// Every whole word equal to the display name is renamed, now and by the next rename.
for (const displayName of new Set([current.displayName, target.displayName])) {
  if (!displayName.includes(' ')) {
    console.warn(
      `Note: the display name "${displayName}" is one word; every "${displayName}" outside docs/adr/ is renamed with it.`,
    );
  }
}

const changed = applyRename(repoRoot, current, target);
console.log(
  `Renamed "${current.name}" (${current.scope}, "${current.displayName}", ports from ${current.portBase}) to ` +
    `"${target.name}" (${target.scope}, "${target.displayName}", ports from ${target.portBase}).`,
);
console.log(`${changed.length} file(s) changed. Next: pnpm install && pnpm format && pnpm verify`);
