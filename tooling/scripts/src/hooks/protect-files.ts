// PreToolUse guard: refuses tool calls that would read or write secret-bearing files, and Bash
// commands that push or merge outside the working agreement (git-push-guard.ts).
// Best effort only. It reduces accidents; it is not a security boundary (see .claude/rules/security.md).
import { pullRequestsOf } from './branch-pull-requests.ts';
import { classifyGitCommand, type GuardContext } from './git-push-guard.ts';
import { getString, isRecord } from './hook-io.ts';
import { releaseTagState } from './release-tag-state.ts';

export interface Verdict {
  readonly blocked: boolean;
  readonly reason?: string;
  /** What was refused: a protected file, or a push or merge. */
  readonly kind?: 'secret' | 'git';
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

/** Shell tools whose command is checked for protected paths, pushes and merges. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell']);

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
  // A repository's own configuration and hooks: changing them redirects the allowed push.
  const gitDir = segments.findIndex((segment) => segment.toLowerCase() === '.git');
  if (gitDir !== -1) {
    const inside = segments.slice(gitDir + 1).map((segment) => segment.toLowerCase());
    // Also a worktree's or a submodule's (`.git/worktrees/x/config.worktree`, `.git/modules/x/config`).
    const last = inside.at(-1) ?? '';
    if (inside.includes('hooks') || last === 'config' || last === 'config.worktree')
      return `git configuration (.git/${inside.join('/')})`;
  }
  // The user's own git configuration, which can redirect a push as well (pushInsteadOf, pushurl).
  const lower = segments.map((segment) => segment.toLowerCase());
  // `gitconfig` is the system-wide file (`/etc/gitconfig`, Git for Windows `etc\gitconfig`).
  const name = base.toLowerCase();
  if (
    name === '.gitconfig' ||
    name === 'gitconfig' ||
    lower.slice(-3).join('/') === '.config/git/config'
  ) {
    return `user git configuration (${base})`;
  }
  const secretDir = segments.slice(0, -1).find((segment) => SECRET_DIRS.has(segment.toLowerCase()));
  return secretDir === undefined ? undefined : `file inside a '${secretDir}' directory`;
}

/** Splits a shell command into path-like tokens. Heuristic: quoting and redirection are treated as separators. */
export function tokenize(command: string): string[] {
  return command.split(/[\s'"`=<>|;&()]+/).filter((token) => token !== '');
}

/** A path compared across Windows, Git Bash and POSIX spellings (`C:\a`, `/c/a`, `c:/a`). */
function normalizePath(value: string): string {
  return value
    .replace(/\\/g, '/')
    .replace(/^\/([a-z])\//i, '$1:/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

/**
 * Whether the tool runs inside the project directory. Unknown when the hook input or the
 * environment does not say, which counts as inside: the guard's other checks still apply.
 */
export function isInside(cwd: string | undefined, projectDir: string | undefined): boolean {
  if (cwd === undefined || projectDir === undefined || projectDir === '') return true;
  const directory = normalizePath(cwd);
  const project = normalizePath(projectDir);
  return directory === project || directory.startsWith(`${project}/`);
}

/**
 * `pullRequests` reads a branch's pull requests for the guard's deletion form, `tagState` a tag's
 * state for its two tag forms; tests pass their own.
 */
export function evaluate(
  input: unknown,
  pullRequests: GuardContext['pullRequestsOf'] = pullRequestsOf,
  tagState: GuardContext['releaseTagState'] = releaseTagState,
): Verdict {
  if (!isRecord(input)) return { blocked: false };
  const tool = getString(input, 'tool_name');
  const toolInput = input['tool_input'];
  if (tool === undefined) return { blocked: false };

  if (SHELL_TOOLS.has(tool)) {
    const command = getString(toolInput, 'command') ?? '';
    const cwd = getString(input, 'cwd');
    const project = process.env['CLAUDE_PROJECT_DIR'];
    const insideProject = isInside(cwd, project);
    const gitReason = classifyGitCommand(command, {
      insideProject,
      // Each inside the other: the same directory.
      atProjectRoot: insideProject && isInside(project, cwd),
      pullRequestsOf: pullRequests,
      releaseTagState: tagState,
    });
    if (gitReason !== undefined) return { blocked: true, reason: gitReason, kind: 'git' };
    for (const token of tokenize(command)) {
      const reason = classifyPath(token);
      if (reason !== undefined) {
        return {
          blocked: true,
          reason: `${tool} command references a protected ${reason}`,
          kind: 'secret',
        };
      }
    }
    return { blocked: false };
  }

  for (const field of PATH_FIELDS[tool] ?? []) {
    const value = getString(toolInput, field);
    if (value === undefined) continue;
    const reason = classifyPath(value);
    if (reason !== undefined) {
      return { blocked: true, reason: `${tool} targets a protected ${reason}`, kind: 'secret' };
    }
  }
  return { blocked: false };
}
