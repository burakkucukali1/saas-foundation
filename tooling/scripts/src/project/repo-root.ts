import path from 'node:path';

/** Repository root, derived from this file's location (tooling/scripts/src/project). */
export const repoRoot: string = path.resolve(import.meta.dirname, '..', '..', '..', '..');
