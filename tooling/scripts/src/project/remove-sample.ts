// Removes the deletable samples (docs/adr/0003) from a copied product. Node built-ins only.
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { CATALOG_FILE, updateCatalog, withoutServicePermissions } from '../service/catalog.ts';
import { SAMPLE } from '../service/template.ts';

/**
 * The samples, relative to the repository root. Nothing outside them depends on them
 * (.dependency-cruiser.mjs: nothing-depends-on-examples), and check:template skips a missing sample.
 */
export const SAMPLE_PATHS: readonly string[] = [`${SAMPLE.location}/${SAMPLE.name}`];

/** How the result names the sample's permissions, removed from the catalog. */
export const SAMPLE_PERMISSIONS = `${CATALOG_FILE} (the ${SAMPLE.name} permissions)`;

/**
 * Deletes the samples that exist, then their parent folders when that leaves them empty, and the
 * sample's permissions from the catalog. Returns what it removed (paths relative, posix style);
 * empty when there was nothing to remove.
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
  if (updateCatalog(root, (source) => withoutServicePermissions(source, SAMPLE.name))) {
    removed.push(SAMPLE_PERMISSIONS);
  }
  return removed;
}
