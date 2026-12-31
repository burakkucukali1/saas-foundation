// Whether a release tag exists already, here or on GitHub, read for the guard's two tag forms
// (git-push-guard.ts, docs/adr/0014). Fails closed: anything unexpected gives undefined, and the
// guard then refuses the command.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  lookupEnvironment,
  originPushUrl,
  repositoryOf,
  type Run,
} from './branch-pull-requests.ts';
import type { ReleaseTagState } from './git-push-guard.ts';

/**
 * The three calls together stay under the hook's own 30 seconds (.claude/settings.json), since what
 * happens to a command whose hook times out is unverified (docs/adr/0030).
 */
export const TIMEOUT_MS = 8000;

const run: Run = (command, args, options) =>
  spawnSync(command, args, { ...options, encoding: 'utf8', timeout: TIMEOUT_MS });

/**
 * The state of `tag`, which has already matched the guard's version pattern. The remote is the one
 * `origin` pushes to, and it must be a GitHub repository.
 */
export function releaseTagState(
  tag: string,
  projectDir: string | undefined = process.env['CLAUDE_PROJECT_DIR'],
  runCommand: Run = run,
): ReleaseTagState | undefined {
  if (projectDir === undefined || projectDir === '') return undefined;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'release-tag-state-'));
  try {
    // No password prompt: without a stored credential the lookup fails, and the guard refuses.
    const env = { ...lookupEnvironment(process.env), GIT_TERMINAL_PROMPT: '0' };
    return lookUp(tag, projectDir, runCommand, { cwd, env });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

function lookUp(
  tag: string,
  projectDir: string,
  runCommand: Run,
  options: { cwd: string; env: NodeJS.ProcessEnv },
): ReleaseTagState | undefined {
  const ref = `refs/tags/${tag}`;
  const local = runCommand(
    'git',
    ['-C', projectDir, 'for-each-ref', '--format=%(objecttype)', ref],
    options,
  );
  if (local.status !== 0) return undefined;
  const url = originPushUrl(projectDir, runCommand, options);
  if (url === undefined || repositoryOf(url) === undefined) return undefined;
  const remote = runCommand('git', ['ls-remote', '--tags', url, ref], options);
  if (remote.status !== 0) return undefined;
  const type = local.stdout.trim();
  return {
    local: type === '' ? 'none' : type === 'tag' ? 'annotated' : 'other',
    onRemote: remote.stdout.trim() !== '',
  };
}
