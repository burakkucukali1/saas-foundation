// Creates and updates the local .env from .env.example. Values are generated, never printed.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

export const GENERATE_PLACEHOLDER = '__GENERATE__';

export function generateSecret(): string {
  return randomBytes(24).toString('base64url');
}

export interface EnvInitResult {
  readonly created: boolean;
  readonly addedKeys: readonly string[];
}

/**
 * Writes `target` from `example`: every `__GENERATE__` becomes a random value. If `target` exists,
 * its values are kept and only keys missing from it are appended.
 */
export function initEnvFile(
  example: string,
  target: string,
  generate: () => string = generateSecret,
): EnvInitResult {
  const exampleLines = readFileSync(example, 'utf8').split(/\r?\n/);
  const resolve = (line: string): string =>
    line.replace(new RegExp(`=${GENERATE_PLACEHOLDER}$`), () => `=${generate()}`);
  const keyOf = (line: string): string | undefined => /^([A-Z0-9_]+)=/.exec(line)?.[1];

  if (!existsSync(target)) {
    // 'wx': fail instead of following a file or symlink created in the meantime.
    writeFileSync(target, exampleLines.map(resolve).join('\n'), { mode: 0o600, flag: 'wx' });
    restrictToOwner(target);
    return {
      created: true,
      addedKeys: exampleLines.map(keyOf).filter((key) => key !== undefined),
    };
  }

  const current = readFileSync(target, 'utf8');
  const existing = new Set(Object.keys(parseEnv(current)));
  const missing = exampleLines.filter((line) => {
    const key = keyOf(line);
    return key !== undefined && !existing.has(key);
  });
  if (missing.length > 0) {
    const separator = current.endsWith('\n') ? '' : '\n';
    writeFileSync(target, `${current}${separator}${missing.map(resolve).join('\n')}\n`);
  }
  restrictToOwner(target);
  return { created: false, addedKeys: missing.map((line) => keyOf(line) ?? '') };
}

/** Owner read/write only. Windows ignores POSIX modes; there the profile folder's ACL applies. */
export function restrictToOwner(file: string): void {
  if (process.platform !== 'win32') chmodSync(file, 0o600);
}

/**
 * Keys that `example` defines but `target` (if it exists) does not, each mapped to a value that is
 * never used. Stopping or removing containers needs no secrets, but Compose still interpolates the
 * whole file: this lets `infra:down` and `infra:reset` work before `env:init` added new keys.
 */
export function stopOnlyPlaceholders(
  example: string,
  target: string,
): Readonly<Record<string, string>> {
  const exampleKeys = Object.keys(parseEnv(readFileSync(example, 'utf8')));
  const present = existsSync(target)
    ? new Set(Object.keys(parseEnv(readFileSync(target, 'utf8'))))
    : new Set<string>();
  return Object.fromEntries(
    exampleKeys.filter((key) => !present.has(key)).map((key) => [key, 'unused-when-stopping']),
  );
}

/** Reads a dotenv file into an object without touching process.env. */
export function readEnvFile(file: string): Readonly<Record<string, string>> {
  if (!existsSync(file)) {
    throw new Error(`${file} not found. Run \`pnpm env:init\` first.`);
  }
  return parseEnv(readFileSync(file, 'utf8')) as Record<string, string>;
}
