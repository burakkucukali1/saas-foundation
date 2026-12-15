// Checks that package names agree with project.config.json (runs after install: uses `yaml`).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { readConfig } from './names.ts';

interface Manifest {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

function readManifest(dir: string): Manifest {
  return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as Manifest;
}

/** Workspace package directories, from the `dir/*` globs in pnpm-workspace.yaml. */
export function workspacePackageDirs(root: string): string[] {
  const workspace = parse(readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8')) as {
    packages?: string[];
  };
  const dirs: string[] = [];
  for (const glob of workspace.packages ?? []) {
    if (!glob.endsWith('/*')) throw new Error(`Unsupported workspace glob "${glob}" (use "dir/*")`);
    const base = path.join(root, glob.slice(0, -2));
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const dir = path.join(base, entry.name);
      if (entry.isDirectory() && existsSync(path.join(dir, 'package.json'))) dirs.push(dir);
    }
  }
  return dirs.sort();
}

/** Problems where the repository disagrees with project.config.json. Empty means consistent. */
export function checkNames(root: string): string[] {
  const config = readConfig(root);
  const problems: string[] = [];
  const rootName = readManifest(root).name;
  if (rootName !== config.name) {
    problems.push(`root package.json name is "${String(rootName)}", expected "${config.name}"`);
  }
  for (const dir of workspacePackageDirs(root)) {
    const manifest = readManifest(dir);
    const where = path.relative(root, dir).split(path.sep).join('/');
    if (manifest.name?.startsWith(`${config.scope}/`) !== true) {
      problems.push(
        `${where}: package name "${String(manifest.name)}" must start with "${config.scope}/"`,
      );
    }
    const dependencies = {
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
    };
    for (const [dependency, range] of Object.entries(dependencies)) {
      if (range.startsWith('workspace:') && !dependency.startsWith(`${config.scope}/`)) {
        problems.push(
          `${where}: workspace dependency "${dependency}" must start with "${config.scope}/"`,
        );
      }
    }
  }
  problems.push(...checkRealmNames(root, config.name));
  problems.push(...checkRedisKeyPrefixes(root, config.name));
  return problems;
}

export const COMPOSE_FILE = 'infra/compose.yaml';

/** Splits a redis-server command line into arguments (double quotes group, as in sh). */
function commandArguments(command: string): string[] {
  return [...command.matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2] ?? '');
}

/**
 * Key permissions of the Redis users in a redis-server command line (`--user <name> <rules>...`).
 * Every user except `admin` may only have the key pattern `~<project-name>:<user>:*`: no
 * `allkeys`, no other pattern, no read/write selectors (`%R~`, `%W~`, `%RW~`), so that consumers
 * and products sharing a Redis server cannot reach each other's keys.
 */
export function redisKeyPatternProblems(command: string, expected: string): string[] {
  const args = commandArguments(command);
  const problems: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== '--user') continue;
    const user = args[index + 1] ?? '';
    const rules: string[] = [];
    for (index += 2; index < args.length && !(args[index] ?? '').startsWith('--'); index += 1) {
      rules.push(args[index] ?? '');
    }
    index -= 1;
    if (user === 'admin') continue;
    const allowed = `~${expected}:${user}:*`;
    for (const rule of rules) {
      const isKeyRule = rule === 'allkeys' || rule.startsWith('~') || /^%(R|W|RW)~/.test(rule);
      if (isKeyRule && rule !== allowed) {
        problems.push(
          `${COMPOSE_FILE}: Redis user "${user}" has key permission "${rule}"; only "${allowed}" is allowed`,
        );
      }
    }
  }
  return problems;
}

/** The command line of the `redis` service in a Compose file, or undefined if there is none. */
export function redisCommand(composeText: string): string | undefined {
  const compose = parse(composeText) as { services?: Record<string, { command?: unknown }> };
  const command = compose.services?.['redis']?.command;
  if (typeof command === 'string') return command;
  return Array.isArray(command) ? command.map(String).join(' ') : undefined;
}

function checkRedisKeyPrefixes(root: string, expected: string): string[] {
  const file = path.join(root, COMPOSE_FILE);
  if (!existsSync(file)) return [];
  const command = redisCommand(readFileSync(file, 'utf8'));
  return command === undefined ? [] : redisKeyPatternProblems(command, expected);
}

/** Keycloak realm files (infra/keycloak/realms/*.json) must name the realm after the project. */
export const REALM_DIR = 'infra/keycloak/realms';

function checkRealmNames(root: string, expected: string): string[] {
  const dir = path.join(root, REALM_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .flatMap((file) => {
      const realm = (JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as { realm?: unknown })
        .realm;
      const problems: string[] = [];
      if (realm !== expected) {
        problems.push(`${REALM_DIR}/${file}: realm is "${String(realm)}", expected "${expected}"`);
      }
      // Keycloak's directory import requires the file name `<realm>-realm.json`.
      if (file !== `${expected}-realm.json`) {
        problems.push(`${REALM_DIR}/${file}: file must be named "${expected}-realm.json"`);
      }
      return problems;
    });
}
