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

/** `owner/name` of a remote URL: `git@host:o/n.git`, `alias:o/n.git`, `https://host/o/n(.git)`. */
const REPOSITORY = /[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

/** The host of a remote URL: `scheme://[user@]host`, `[user@]host:`. */
const HOST = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/:]+@)?([^:/]+)[:/]/i;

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
 * `owner/name` of the `origin` remote's URL, or undefined when it does not look like one. gh reads
 * github.com, so a URL of another real host (a name with a dot) is undefined too; an SSH alias of
 * `~/.ssh/config` (`github-b1:o/n.git`) has no dot and is taken as GitHub.
 */
export function repositoryOf(remoteUrl: string): string | undefined {
  const url = remoteUrl.trim();
  const host = HOST.exec(url)?.[1];
  if (host === undefined || (host.includes('.') && host.toLowerCase() !== 'github.com')) {
    return undefined;
  }
  const match = REPOSITORY.exec(url);
  return match === null ? undefined : `${match[1] ?? ''}/${match[2] ?? ''}`;
}

/** The hook's environment without the variables that redirect gh. */
export function lookupEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !GH_TARGET_VARIABLES.test(key)));
}

type Run = (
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

function lookUp(
  branch: string,
  projectDir: string,
  runCommand: Run,
  options: { cwd: string; env: NodeJS.ProcessEnv },
): readonly BranchPullRequest[] | undefined {
  const remote = runCommand(
    'git',
    ['-C', projectDir, 'remote', 'get-url', '--push', 'origin'],
    options,
  );
  const repository = remote.status === 0 ? repositoryOf(remote.stdout) : undefined;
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
