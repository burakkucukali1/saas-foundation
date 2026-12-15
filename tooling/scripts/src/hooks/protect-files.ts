// PreToolUse guard: refuses tool calls that would read or write secret-bearing files.
// Best effort only. It reduces accidents; it is not a security boundary (see .claude/rules/security.md).
import { getString, isRecord } from './hook-io.ts';

export interface Verdict {
  readonly blocked: boolean;
  readonly reason?: string;
}

const ALLOWED_NAMES: readonly RegExp[] = [/^\.env\.example$/i];

const SECRET_NAMES: readonly { readonly pattern: RegExp; readonly label: string }[] = [
  // .env, .env.local, .env.production, and globs such as .env* or .env.*
  { pattern: /^\.env([.*].*)?$/i, label: 'environment file' },
  { pattern: /\.(pem|key|p12|pfx|jks|keystore)$/i, label: 'key or certificate file' },
  { pattern: /^id_(rsa|dsa|ecdsa|ed25519)$/i, label: 'SSH private key' },
  { pattern: /^\.(netrc|pgpass)$/i, label: 'credential file' },
];

const SECRET_DIRS: ReadonlySet<string> = new Set(['secrets', '.ssh', '.aws', '.gnupg']);

/** Tool input fields that carry a path or glob, per tool. Write content is deliberately not inspected. */
const PATH_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Read: ['file_path'],
  Edit: ['file_path'],
  Write: ['file_path'],
  MultiEdit: ['file_path'],
  NotebookEdit: ['notebook_path'],
  Grep: ['path', 'glob'],
  Glob: ['path', 'pattern'],
};

/** Returns a description of why the path is protected, or undefined when it is not. */
export function classifyPath(filePath: string): string | undefined {
  const segments = filePath.split(/[\\/]+/).filter((segment) => segment !== '');
  const base = segments.at(-1) ?? '';
  if (ALLOWED_NAMES.some((pattern) => pattern.test(base))) return undefined;
  for (const { pattern, label } of SECRET_NAMES) {
    if (pattern.test(base)) return `${label} (${base})`;
  }
  const secretDir = segments.slice(0, -1).find((segment) => SECRET_DIRS.has(segment.toLowerCase()));
  return secretDir === undefined ? undefined : `file inside a '${secretDir}' directory`;
}

/** Splits a shell command into path-like tokens. Heuristic: quoting and redirection are treated as separators. */
export function tokenize(command: string): string[] {
  return command.split(/[\s'"`=<>|;&()]+/).filter((token) => token !== '');
}

export function evaluate(input: unknown): Verdict {
  if (!isRecord(input)) return { blocked: false };
  const tool = getString(input, 'tool_name');
  const toolInput = input['tool_input'];
  if (tool === undefined) return { blocked: false };

  if (tool === 'Bash') {
    const command = getString(toolInput, 'command') ?? '';
    for (const token of tokenize(command)) {
      const reason = classifyPath(token);
      if (reason !== undefined) {
        return { blocked: true, reason: `Bash command references a protected ${reason}` };
      }
    }
    return { blocked: false };
  }

  for (const field of PATH_FIELDS[tool] ?? []) {
    const value = getString(toolInput, field);
    if (value === undefined) continue;
    const reason = classifyPath(value);
    if (reason !== undefined) {
      return { blocked: true, reason: `${tool} targets a protected ${reason}` };
    }
  }
  return { blocked: false };
}
