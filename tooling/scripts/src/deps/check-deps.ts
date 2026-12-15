import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../project/repo-root.ts';

/** Folders whose code the dependency rules cover (.dependency-cruiser.mjs). */
export const DEPENDENCY_ROOTS = ['packages', 'services', 'examples', 'apps', 'tooling'] as const;

const CONFIG = path.join(repoRoot, '.dependency-cruiser.mjs');
const DEPCRUISE = path.join(
  repoRoot,
  'node_modules',
  'dependency-cruiser',
  'bin',
  'dependency-cruiser.mjs',
);

export interface DependencyCheckResult {
  readonly ok: boolean;
  readonly output: string;
}

/**
 * Runs dependency-cruiser with the repository's rules on the roots that exist under `cwd`.
 * A copied product may not have services/ or apps/ yet; depcruise refuses missing folders.
 */
export function checkDependencies(cwd: string = repoRoot): DependencyCheckResult {
  const roots = DEPENDENCY_ROOTS.filter((root) => existsSync(path.join(cwd, root)));
  if (roots.length === 0) return { ok: true, output: 'no folders to check' };
  const result = spawnSync(process.execPath, [DEPCRUISE, '--config', CONFIG, ...roots], {
    cwd,
    encoding: 'utf8',
  });
  if (result.error !== undefined) throw result.error;
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}`.trim() };
}
