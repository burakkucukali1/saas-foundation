// Project naming: reads project.config.json and renames a copy.
// Node built-ins only: `pnpm project:init` must run on a fresh copy before `pnpm install`.
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { isValidPortBase, MAX_PORT_BASE, MIN_PORT_BASE } from '../infra/ports.ts';

export interface ProjectConfig {
  readonly name: string;
  readonly scope: string;
  /** The name people read: the web app's title, the Grafana folder. */
  readonly displayName: string;
  /** First host port of the local infrastructure (see ../infra/ports.ts). */
  readonly portBase: number;
}

export const CONFIG_FILE = 'project.config.json';

/**
 * Paths never rewritten by a rename. The first three record history, not current names. Database
 * migrations (any `migrations/` folder) and the database's provisioning hold names per service, never
 * the product's (docs/adr/0032): a rename must not rewrite a migration that already ran.
 */
export const RENAME_EXCLUDES: readonly string[] = [
  'docs/adr/',
  'CHANGELOG.md',
  'FOUNDATION_BASE',
  '**/migrations/',
  'infra/postgres/',
];

/**
 * Names a project may not take: a later rename would rewrite every whole word of them, and they are
 * the words of the database, the infrastructure and the code (docs/adr/0032). The folder names of
 * the services, packages and apps are refused as well (reservedNameProblem).
 */
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  'app',
  'public',
  'postgres',
  'template0',
  'template1',
  'keycloak',
  'redis',
  'rabbitmq',
  'grafana',
  'prometheus',
  'loki',
  'tempo',
  'mailpit',
  'otel-collector',
  'tenant',
  'tenant-id',
  'tenants',
  'outbox',
  'inbox',
  'migrator',
  'service',
  'services',
  'web',
  'workspace',
]);

/** Why `name` may not be the project's name in the repository at `root`, or undefined. */
export function reservedNameProblem(root: string, name: string): string | undefined {
  if (RESERVED_NAMES.has(name)) {
    return `"${name}" is a word of the database, the infrastructure or the code`;
  }
  for (const parent of ['services', 'packages', 'apps', 'examples', 'tooling']) {
    const dir = path.join(root, parent);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name === name) return `"${name}" is the name of ${parent}/${name}`;
      // A service's database roles (`<service>_app`, `<service>_migrator`).
      if (name === `${entry.name}-app` || name === `${entry.name}-migrator`) {
        return `"${name}" is a database role of ${parent}/${entry.name}`;
      }
    }
  }
  return schemaWordProblem(root, name);
}

/**
 * A name whose kebab, snake or SCREAMING spelling is a word of the schema (a table, column, setting
 * or role in a migration or the database's provisioning): the rename leaves those files alone but
 * would rewrite the same word in the code that uses it. Read from the files, so a new migration
 * reserves its words too.
 */
function schemaWordProblem(root: string, name: string): string | undefined {
  const spellings = nameSpellings(name);
  const words = [...new Set([name, spellings.snake, spellings.screaming])];
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_])(?:${words.map(escapeRegExp).join('|')})(?![A-Za-z0-9_])`,
  );
  const schemaFiles = listFiles(root).filter((relative) =>
    isExcluded(relative, ['**/migrations/', 'infra/postgres/']),
  );
  for (const relative of schemaFiles) {
    const text = readText(path.join(root, relative));
    if (text !== undefined && pattern.test(text)) {
      return `"${name}" is a word of the database schema (${relative})`;
    }
  }
  return undefined;
}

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
// Letters, digits, spaces and . & + -, at most 60 characters, no space at either end.
const DISPLAY_NAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9 .&+-]{0,58}[A-Za-z0-9.+])?$/;

/** The display name a kebab-case name gives when none is chosen: "acme-crm" is "Acme Crm". */
export function defaultDisplayName(name: string): string {
  return name
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function validateConfig(value: unknown): ProjectConfig {
  if (typeof value !== 'object' || value === null)
    throw new Error(`${CONFIG_FILE} must be an object`);
  const { name, scope, displayName, portBase } = value as Record<string, unknown>;
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    throw new Error(`"name" must be kebab-case (got ${JSON.stringify(name)})`);
  }
  if (typeof scope !== 'string' || !SCOPE_PATTERN.test(scope)) {
    throw new Error(`"scope" must look like @kebab-case (got ${JSON.stringify(scope)})`);
  }
  if (typeof displayName !== 'string' || !DISPLAY_NAME_PATTERN.test(displayName)) {
    throw new Error(
      `"displayName" must be letters, digits, spaces and . & + -, at most 60 characters (got ${JSON.stringify(displayName)})`,
    );
  }
  // The display name is renamed first and everywhere: equal to the PascalCase name it would rename
  // code (`new Acme()`) into prose.
  if (displayName === nameSpellings(name).pascal) {
    throw new Error(
      `"displayName" must differ from the name in PascalCase (${displayName}); add a word, e.g. "${displayName} App"`,
    );
  }
  if (!isValidPortBase(portBase)) {
    throw new Error(
      `"portBase" must be an integer from ${MIN_PORT_BASE} to ${MAX_PORT_BASE} (got ${JSON.stringify(portBase)})`,
    );
  }
  return { name, scope, displayName, portBase };
}

/** What `pnpm project:init` was given; every value as typed. */
export interface InitArguments {
  readonly name?: string | undefined;
  readonly scope?: string | undefined;
  readonly displayName?: string | undefined;
  readonly portBase?: string | undefined;
}

/**
 * The configuration `pnpm project:init` renames to: what was given, the rest kept. A new name
 * without a display name of its own gets one made from it; the same name keeps the current one.
 */
export function targetConfig(current: ProjectConfig, args: InitArguments): ProjectConfig {
  if (args.name === undefined) throw new Error('--name is required');
  if (args.portBase !== undefined && !/^\d+$/.test(args.portBase)) {
    throw new Error(`--port-base must be a number (got ${JSON.stringify(args.portBase)})`);
  }
  const displayName =
    args.displayName ??
    (args.name === current.name ? current.displayName : defaultDisplayName(args.name));
  if (
    args.displayName === undefined &&
    (displayName.length > 60 || displayName === nameSpellings(args.name).pascal)
  ) {
    throw new Error(
      `The display name made from the name ("${displayName}") cannot be used; pass --display-name`,
    );
  }
  return validateConfig({
    name: args.name,
    scope: args.scope ?? current.scope,
    displayName,
    portBase: args.portBase === undefined ? current.portBase : Number(args.portBase),
  });
}

export function readConfig(root: string): ProjectConfig {
  return validateConfig(JSON.parse(readFileSync(path.join(root, CONFIG_FILE), 'utf8')) as unknown);
}

export function writeConfig(root: string, config: ProjectConfig): void {
  const file = path.join(root, CONFIG_FILE);
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(
    file,
    `${JSON.stringify({ ...raw, name: config.name, scope: config.scope, displayName: config.displayName, portBase: config.portBase }, null, 2)}\n`,
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

type Spelling = 'snake' | 'screaming' | 'camel' | 'pascal';

/** The name as code spells it in other places: `acme_crm`, `ACME_CRM`, `acmeCrm`, `AcmeCrm`. */
export function nameSpellings(name: string): Readonly<Record<Spelling, string>> {
  const words = name.split('-');
  const capitalized = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return {
    snake: words.join('_'),
    screaming: words.join('_').toUpperCase(),
    camel: (words[0] ?? '') + capitalized.slice(1).join(''),
    pascal: capitalized.join(''),
  };
}

/** Patterns that identify the current names, paired with their replacements. */
export function renameRules(
  from: ProjectConfig,
  to: ProjectConfig,
): readonly (readonly [RegExp, string])[] {
  const fromSpellings = nameSpellings(from.name);
  const toSpellings = nameSpellings(to.name);
  // A spelling equal to the name (a one-word name) is covered by the name's own rule.
  const spellings = (Object.keys(fromSpellings) as Spelling[]).filter(
    (spelling) => fromSpellings[spelling] !== from.name,
  );
  return [
    // The display name first: it may contain a spelling of the name ("Acme Inc" holds "Acme"), which
    // a later rule would rename on its own. Matched exactly, as a whole phrase.
    [new RegExp(`(?<![\\w])${escapeRegExp(from.displayName)}(?![\\w])`, 'g'), to.displayName],
    [new RegExp(`${escapeRegExp(from.scope)}/`, 'g'), `${to.scope}/`],
    // The scope on its own (`"scope": "@acme"`), not a longer one.
    [new RegExp(`(?<![\\w@-])${escapeRegExp(from.scope)}(?![\\w-])`, 'g'), to.scope],
    // The name may be followed by "-" (derived names such as "<name>-realm.json"), not by a word character.
    [new RegExp(`(?<![\\w-])${escapeRegExp(from.name)}(?!\\w)`, 'g'), to.name],
    // Other spellings may be followed by "_" (`ACME_CRM_URL`), and camel and Pascal case by a
    // capital (`acmeCrmConfig`). Pascal case may also end an identifier (`createAcmeCrm`).
    ...spellings.map((spelling) => {
      const after = spelling === 'camel' || spelling === 'pascal' ? 'a-z0-9' : 'A-Za-z0-9';
      // Only a name of two words or more is distinct enough inside a longer identifier: a one-word
      // `store` must not rename `SessionStore`.
      const before = spelling === 'pascal' && from.name.includes('-') ? 'A-Z0-9' : 'A-Za-z0-9';
      return [
        new RegExp(`(?<![${before}])${escapeRegExp(fromSpellings[spelling])}(?![${after}])`, 'g'),
        toSpellings[spelling],
      ] as const;
    }),
  ];
}

function isExcluded(relativePath: string, excludes: readonly string[]): boolean {
  return excludes.some((entry) => {
    // "**/<folder>/": that folder at any depth.
    if (entry.startsWith('**/')) {
      const folder = entry.slice(3);
      return relativePath.startsWith(folder) || relativePath.includes(`/${folder}`);
    }
    return entry.endsWith('/') ? relativePath.startsWith(entry) : relativePath === entry;
  });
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
  const files = listFiles(root).filter((relative) => !isExcluded(relative, RENAME_EXCLUDES));
  // Before anything is written: no file may be renamed onto one that exists.
  for (const relative of files) {
    const renamedBase = rewrite(path.basename(relative), rules);
    if (renamedBase === path.basename(relative)) continue;
    if (existsSync(path.join(root, path.dirname(relative), renamedBase))) {
      throw new Error(`Cannot rename ${relative}: ${renamedBase} exists already`);
    }
  }
  const changed: string[] = [];
  for (const relative of files) {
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
