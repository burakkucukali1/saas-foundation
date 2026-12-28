// The pull requests of a branch, read with `gh pr list` for the guard's one deletion form
// (git-push-guard.ts, docs/adr/0030). Fails closed: anything unexpected gives undefined, and the
// guard then refuses the deletion.
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import os from 'node:os';
import { z } from 'zod';
import type { BranchPullRequest } from './git-push-guard.ts';

const PULL_REQUESTS = z.array(z.object({ state: z.string(), isCrossRepository: z.boolean() }));

/** Environment that would point gh at another repository, host, account or configuration. */
const GH_TARGET_VARIABLES =
  /^(GH_REPO|GH_HOST|GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GH_CONFIG_DIR|GH_ENTERPRISE_HOST)$/i;

/** `owner/name` of a remote URL: `git@host:o/n.git`, `alias:o/n.git`, `https://host/o/n(.git)`. */
const REPOSITORY = /[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

/** Reads the output of `gh pr list --json state,isCrossRepository`; undefined when it is not that. */
export function parsePullRequests(output: string): readonly BranchPullRequest[] | undefined {
  try {
    const parsed = PULL_REQUESTS.safeParse(JSON.parse(output));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** `owner/name` of the `origin` remote's URL, or undefined when it does not look like one. */
export function repositoryOf(remoteUrl: string): string | undefined {
  const match = REPOSITORY.exec(remoteUrl.trim());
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
 * pushes to. `branch` has already matched the guard's stage-branch pattern. gh runs from the
 * temporary directory with `--repo`, so neither a remote it would prefer (`upstream`) nor a `gh`
 * file in the project, nor `GH_REPO` and the like, can change which repository is read.
 */
export function pullRequestsOf(
  branch: string,
  projectDir: string | undefined = process.env['CLAUDE_PROJECT_DIR'],
  runCommand: Run = run,
): readonly BranchPullRequest[] | undefined {
  if (projectDir === undefined || projectDir === '') return undefined;
  const env = lookupEnvironment(process.env);
  const remote = runCommand('git', ['-C', projectDir, 'remote', 'get-url', 'origin'], {
    cwd: os.tmpdir(),
    env,
  });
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
    ],
    { cwd: os.tmpdir(), env },
  );
  return listed.status === 0 ? parsePullRequests(listed.stdout) : undefined;
}
