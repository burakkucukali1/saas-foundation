// Project naming: reads project.config.json and renames a copy.
// Node built-ins only: `pnpm project:init` must run on a fresh copy before `pnpm install`.
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { isValidPortBase, MAX_PORT_BASE, MIN_PORT_BASE } from '../infra/ports.ts';

export interface ProjectConfig {
  readonly name: string;
  readonly scope: string;
  /** First host port of the local infrastructure (see ../infra/ports.ts). */
  readonly portBase: number;
}

export const CONFIG_FILE = 'project.config.json';

/** Paths never rewritten by a rename: they record history, not current names. */
export const RENAME_EXCLUDES: readonly string[] = ['docs/adr/', 'CHANGELOG.md', 'FOUNDATION_BASE'];

const SKIP_DIRS: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  '.turbo',
  'dist',
  'coverage',
  '.tmp',
]);
const NAME_PATTERN = /^[a-z][a-z0-9-]*[a-z0-9]$/;
const SCOPE_PATTERN = /^@[a-z][a-z0-9-]*[a-z0-9]$/;

export function validateConfig(value: unknown): ProjectConfig {
  if (typeof value !== 'object' || value === null)
    throw new Error(`${CONFIG_FILE} must be an object`);
  const { name, scope, portBase } = value as Record<string, unknown>;
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    throw new Error(`"name" must be kebab-case (got ${JSON.stringify(name)})`);
  }
  if (typeof scope !== 'string' || !SCOPE_PATTERN.test(scope)) {
    throw new Error(`"scope" must look like @kebab-case (got ${JSON.stringify(scope)})`);
  }
  if (!isValidPortBase(portBase)) {
    throw new Error(
      `"portBase" must be an integer from ${MIN_PORT_BASE} to ${MAX_PORT_BASE} (got ${JSON.stringify(portBase)})`,
    );
  }
  return { name, scope, portBase };
}

export function readConfig(root: string): ProjectConfig {
  return validateConfig(JSON.parse(readFileSync(path.join(root, CONFIG_FILE), 'utf8')) as unknown);
}

export function writeConfig(root: string, config: ProjectConfig): void {
  const file = path.join(root, CONFIG_FILE);
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(
    file,
    `${JSON.stringify({ ...raw, name: config.name, scope: config.scope, portBase: config.portBase }, null, 2)}\n`,
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Patterns that identify the current names, paired with their replacements. */
export function renameRules(
  from: ProjectConfig,
  to: ProjectConfig,
): readonly (readonly [RegExp, string])[] {
  return [
    [new RegExp(`${escapeRegExp(from.scope)}/`, 'g'), `${to.scope}/`],
    // The name may be followed by "-" (derived names such as "<name>-realm.json"), not by a word character.
    [new RegExp(`(?<![\\w-])${escapeRegExp(from.name)}(?!\\w)`, 'g'), to.name],
  ];
}

function isExcluded(relativePath: string, excludes: readonly string[]): boolean {
  return excludes.some((entry) =>
    entry.endsWith('/') ? relativePath.startsWith(entry) : relativePath === entry,
  );
}

/** All files under root (posix-style relative paths), skipping dependency and build directories. */
export function listFiles(root: string): string[] {
  const result: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        result.push(path.relative(root, path.join(dir, entry.name)).split(path.sep).join('/'));
      }
    }
  };
  walk(root);
  return result.sort();
}

function readText(file: string): string | undefined {
  const buffer = readFileSync(file);
  return buffer.subarray(0, 8000).includes(0) ? undefined : buffer.toString('utf8');
}

function rewrite(text: string, rules: readonly (readonly [RegExp, string])[]): string {
  return rules.reduce(
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    text,
  );
}

/**
 * Rewrites every occurrence of the old names in file contents, and renames files whose name contains
 * the old project name (e.g. Keycloak's `<realm>-realm.json`). Returns the changed paths (new names).
 */
export function applyRename(root: string, from: ProjectConfig, to: ProjectConfig): string[] {
  const rules = renameRules(from, to);
  const changed: string[] = [];
  for (const relative of listFiles(root)) {
    if (isExcluded(relative, RENAME_EXCLUDES)) continue;
    let file = path.join(root, relative);
    let current = relative;
    const renamedBase = rewrite(path.basename(relative), rules);
    if (renamedBase !== path.basename(relative)) {
      const target = path.join(path.dirname(file), renamedBase);
      renameSync(file, target);
      file = target;
      current = path.posix.join(path.posix.dirname(relative), renamedBase);
      changed.push(current);
    }
    const text = readText(file);
    if (text === undefined) continue;
    const updated = rewrite(text, rules);
    if (updated !== text) {
      writeFileSync(file, updated);
      if (!changed.includes(current)) changed.push(current);
    }
  }
  writeConfig(root, to);
  return changed;
}

/** Files whose name or content still contains the given names (outside the rename exclusions). */
export function findLeftovers(root: string, names: ProjectConfig): string[] {
  const patterns = renameRules(names, names).map(([pattern]) => pattern);
  const matches = (text: string): boolean =>
    patterns.some((pattern) => new RegExp(pattern.source).test(text));
  return listFiles(root).filter((relative) => {
    if (isExcluded(relative, RENAME_EXCLUDES)) return false;
    if (matches(path.posix.basename(relative))) return true;
    const text = readText(path.join(root, relative));
    return text !== undefined && matches(text);
  });
}
