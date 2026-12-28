// The pull requests of a branch, read with `gh pr list` for the guard's one deletion form
// (git-push-guard.ts, docs/adr/0030). Fails closed: anything unexpected gives undefined, and the
// guard then refuses the deletion.
import { spawnSync } from 'node:child_process';
import { z } from 'zod';
import type { BranchPullRequest } from './git-push-guard.ts';

const PULL_REQUESTS = z.array(z.object({ state: z.string(), isCrossRepository: z.boolean() }));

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
 * Every pull request (open, closed, merged) whose head is `branch`, from the repository of the
 * project directory. `branch` has already matched the guard's stage-branch pattern.
 */
export function pullRequestsOf(
  branch: string,
  projectDir: string | undefined = process.env['CLAUDE_PROJECT_DIR'],
): readonly BranchPullRequest[] | undefined {
  const result = spawnSync(
    'gh',
    ['pr', 'list', '--state', 'all', '--head', branch, '--json', 'state,isCrossRepository'],
    {
      encoding: 'utf8',
      timeout: 8000,
      ...(projectDir === undefined || projectDir === '' ? {} : { cwd: projectDir }),
    },
  );
  return result.status === 0 ? parsePullRequests(result.stdout) : undefined;
}
