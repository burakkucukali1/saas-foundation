// The pull requests of a branch, read with `gh pr list` for the guard's one deletion form
// (git-push-guard.ts, docs/adr/0030). Fails closed: anything unexpected gives undefined, and the
// guard then refuses the deletion.
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { BranchPullRequest } from './git-push-guard.ts';

const PULL_REQUESTS = z.array(z.object({ state: z.string(), isCrossRepository: z.boolean() }));

/** Environment that would point gh at another repository, host, account or configuration. */
const GH_TARGET_VARIABLES =
  /^(GH_REPO|GH_HOST|GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GH_CONFIG_DIR|GH_ENTERPRISE_HOST)$/i;

/**
 * The GitHub remote URLs understood, each ending in `owner/name(.git)`: `https://github.com/`,
 * `ssh://git@github.com/`, `git@github.com:`, and an SSH alias of `~/.ssh/config` (`github-b1:`
 * or `git@github-b1:`, without a dot, so no other host; at least two letters, so no Windows drive).
 */
const GITHUB_URL =
  /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:|(?:git@)?[A-Za-z0-9_-]{2,}:(?!\/))([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i;

/** The most pull requests read; a full page is not trusted to be all of them. */
const LIMIT = 100;

/** Reads the output of `gh pr list --json state,isCrossRepository`; undefined when it is not that. */
export function parsePullRequests(output: string): readonly BranchPullRequest[] | undefined {
  try {
    const parsed = PULL_REQUESTS.safeParse(JSON.parse(output));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `owner/name` of the `origin` remote's URL, or undefined when it is not one of GITHUB_URL's forms:
 * gh reads github.com, so another host, a user or password in the URL, or a local path is refused.
 */
export function repositoryOf(remoteUrl: string): string | undefined {
  const match = GITHUB_URL.exec(remoteUrl.trim());
  return match === null ? undefined : `${match[1] ?? ''}/${match[2] ?? ''}`;
}

/** The hook's environment without the variables that redirect gh. */
export function lookupEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !GH_TARGET_VARIABLES.test(key)));
}

export type Run = (
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => Pick<SpawnSyncReturns<string>, 'status' | 'stdout'>;

const run: Run = (command, args, options) =>
  spawnSync(command, args, { ...options, encoding: 'utf8', timeout: 4000 });

/**
 * Every pull request (open, closed, merged) whose head is `branch`, in the repository `origin`
 * pushes to (its push URL). `branch` has already matched the guard's stage-branch pattern. git and
 * gh run from a new empty directory, and gh with `--repo`, so neither a remote gh would prefer
 * (`upstream`), nor a program or `gh` file in the project or the temporary directory, nor
 * `GH_REPO` and the like, can change which repository is read.
 */
export function pullRequestsOf(
  branch: string,
  projectDir: string | undefined = process.env['CLAUDE_PROJECT_DIR'],
  runCommand: Run = run,
): readonly BranchPullRequest[] | undefined {
  if (projectDir === undefined || projectDir === '') return undefined;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-pull-requests-'));
  try {
    return lookUp(branch, projectDir, runCommand, { cwd, env: lookupEnvironment(process.env) });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

/** The one URL `origin` pushes to. git pushes on every push URL, so two or more give undefined. */
export function originPushUrl(
  projectDir: string,
  runCommand: Run,
  options: { cwd: string; env: NodeJS.ProcessEnv },
): string | undefined {
  const remote = runCommand(
    'git',
    ['-C', projectDir, 'remote', 'get-url', '--push', '--all', 'origin'],
    options,
  );
  if (remote.status !== 0) return undefined;
  const urls = remote.stdout.split(/\r?\n/).filter((line) => line.trim() !== '');
  return urls.length === 1 ? urls[0]?.trim() : undefined;
}

function lookUp(
  branch: string,
  projectDir: string,
  runCommand: Run,
  options: { cwd: string; env: NodeJS.ProcessEnv },
): readonly BranchPullRequest[] | undefined {
  const url = originPushUrl(projectDir, runCommand, options);
  const repository = url === undefined ? undefined : repositoryOf(url);
  if (repository === undefined) return undefined;
  const listed = runCommand(
    'gh',
    [
      'pr',
      'list',
      '--repo',
      repository,
      '--state',
      'all',
      '--head',
      branch,
      '--json',
      'state,isCrossRepository',
      '--limit',
      String(LIMIT),
    ],
    options,
  );
  const pullRequests = listed.status === 0 ? parsePullRequests(listed.stdout) : undefined;
  return pullRequests === undefined || pullRequests.length >= LIMIT ? undefined : pullRequests;
}
