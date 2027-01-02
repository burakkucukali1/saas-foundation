// `pnpm copy:drill [--keep]`: proves the copy workflow. Copies the repository to a temporary folder,
// renames it, removes the samples, installs, formats, adds a service, bumps the version, verifies, and
// checks no old name is left. CI runs this
// on every change.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { findLeftovers, readConfig } from './names.ts';
import { nextVersion } from './next-version.ts';
import { workspaceVersion } from '../service/template.ts';
import { SAMPLE_BLOCK_FILES } from './remove-sample.ts';
import { repoRoot } from './repo-root.ts';

const { values } = parseArgs({ options: { keep: { type: 'boolean', default: false } } });

function step(title: string, command: string, cwd: string): void {
  console.log(`\n== ${title}: ${command}`);
  const result = spawnSync(command, { cwd, shell: true, stdio: 'inherit' });
  if (result.status !== 0)
    throw new Error(`${title} failed with exit code ${String(result.status)}`);
}

const original = readConfig(repoRoot);
const files = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  {
    cwd: repoRoot,
    encoding: 'utf8',
  },
)
  .split('\0')
  .filter((file) => file !== '' && existsSync(path.join(repoRoot, file)));

const target = mkdtempSync(path.join(tmpdir(), 'copy-drill-'));
console.log(`Copying ${files.length} files to ${target}`);
try {
  for (const file of files) {
    const destination = path.join(target, file);
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(path.join(repoRoot, file), destination);
  }
  const drillPortBase = original.portBase === 25000 ? 26000 : 25000;
  step(
    'rename',
    `node tooling/scripts/src/project/init-cli.ts --name drill-product --scope @drill --port-base ${drillPortBase}`,
    target,
  );
  // A product without the samples must pass every check too (docs/adr/0003).
  step('remove the samples', 'node tooling/scripts/src/project/remove-sample-cli.ts', target);
  if (existsSync(path.join(target, 'examples', 'sample'))) {
    throw new Error('examples/sample is still there after project:remove-sample');
  }
  for (const file of SAMPLE_BLOCK_FILES) {
    const text = readFileSync(path.join(target, file), 'utf8');
    if (/sample/i.test(text)) throw new Error(`${file} still mentions the sample after removal`);
  }
  step('install', 'pnpm install --no-frozen-lockfile', target);
  // New names change line widths; the README's copy steps format after installing, and so does the drill.
  step('format', 'pnpm format', target);
  // A new service with another name must pass the same checks as the sample did (docs/adr/0007).
  step('generate a service', 'pnpm service:new drillsvc', target);
  step('install the new service', 'pnpm install --no-frozen-lockfile', target);
  // The release path (docs/adr/0018): a version bump keeps every check green, the new service
  // included, and the tag check accepts the new version.
  writeFileSync(
    path.join(target, '.changeset', 'drill-release.md'),
    "---\n'@drill/drillsvc-service': minor\n---\n\nA fictional change of the drill.\n",
  );
  const changesets = readdirSync(path.join(target, '.changeset'))
    .filter((file) => file.endsWith('.md') && file !== 'README.md')
    .map((file) => readFileSync(path.join(target, '.changeset', file), 'utf8'));
  const expected = nextVersion(workspaceVersion(target), changesets);
  step('version the packages', 'pnpm changeset version', target);
  const version = workspaceVersion(target);
  if (version !== expected) {
    throw new Error(`The version is ${version} after the bump, expected ${expected}`);
  }
  step('check the release tag', `pnpm release:check-tag v${version}`, target);
  step('verify', 'pnpm verify', target);

  const leftovers = findLeftovers(target, original);
  if (leftovers.length > 0) {
    throw new Error(`Old names remain after rename in:\n- ${leftovers.join('\n- ')}`);
  }
  const renamed = readConfig(target);
  if (renamed.portBase !== drillPortBase) {
    throw new Error(`portBase is ${renamed.portBase} after rename, expected ${drillPortBase}`);
  }
  console.log('\ncopy:drill OK');
} catch (error) {
  console.error(`\ncopy:drill FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (values.keep) console.log(`Kept ${target}`);
  else rmSync(target, { recursive: true, force: true });
}
