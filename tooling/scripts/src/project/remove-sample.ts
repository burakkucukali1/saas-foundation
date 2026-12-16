// Removes the deletable samples (docs/adr/0003) from a copied product. Node built-ins only.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
 * Files with blocks for the sample, between a line containing SAMPLE_BLOCK_BEGIN and one containing
 * SAMPLE_BLOCK_END: its local passwords and provisioning (docs/adr/0017).
 */
export const SAMPLE_BLOCK_FILES: readonly string[] = ['.env.example', 'infra/compose.yaml'];
export const SAMPLE_BLOCK_BEGIN = '# >>> sample:';
export const SAMPLE_BLOCK_END = '# <<< sample';

/** The text without its sample blocks, markers included; throws on a block left open. */
export function withoutSampleBlocks(text: string): string {
  const kept: string[] = [];
  let inside = false;
  for (const line of text.split('\n')) {
    if (!inside && line.includes(SAMPLE_BLOCK_BEGIN)) inside = true;
    else if (inside && line.includes(SAMPLE_BLOCK_END)) inside = false;
    else if (!inside) kept.push(line);
  }
  if (inside) throw new Error(`A sample block is not closed with "${SAMPLE_BLOCK_END}".`);
  return kept.join('\n');
}

/**
 * Deletes the samples that exist, then their parent folders when that leaves them empty, and the
 * sample's permissions from the catalog and its blocks from SAMPLE_BLOCK_FILES. Returns what it removed (paths relative, posix style);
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
  for (const relative of SAMPLE_BLOCK_FILES) {
    const file = path.join(root, relative);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    const left = withoutSampleBlocks(text);
    if (left === text) continue;
    writeFileSync(file, left);
    removed.push(`${relative} (the sample blocks)`);
  }
  return removed;
}
