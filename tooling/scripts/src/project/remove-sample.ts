// Removes the deletable samples (docs/adr/0003) from a copied product. Node built-ins only.
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { SAMPLE } from '../service/template.ts';

/**
 * The samples, relative to the repository root. Nothing outside them depends on them
 * (.dependency-cruiser.mjs: nothing-depends-on-examples), and check:template skips a missing sample.
 */
export const SAMPLE_PATHS: readonly string[] = [`${SAMPLE.location}/${SAMPLE.name}`];

/**
 * Deletes the samples that exist, then their parent folders when that leaves them empty. Returns the
 * removed paths (relative, posix style); empty when there was nothing to remove.
 */
export function removeSamples(root: string): string[] {
  const removed: string[] = [];
  for (const relative of SAMPLE_PATHS) {
    const target = path.join(root, relative);
    if (!existsSync(target)) continue;
    rmSync(target, { recursive: true, force: true });
    removed.push(relative);
    const parent = path.dirname(target);
    if (parent !== root && readdirSync(parent).length === 0) {
      rmSync(parent, { recursive: true });
      removed.push(path.relative(root, parent).split(path.sep).join('/'));
    }
  }
  return removed;
}
