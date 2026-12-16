// The permission catalog (packages/contracts/src/permissions.ts, docs/adr/0013) as the tooling edits
// it: each generated service gets a block of permissions between `// <name>:begin` and
// `// <name>:end`, inserted before `// generated-services:end`. Node built-ins only.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const CATALOG_FILE = 'packages/contracts/src/permissions.ts';
const END_MARKER = '  // generated-services:end';

/**
 * The permissions of the template's notes slice (tooling/service-template, operations.ts). A test
 * keeps the sample's block in the real catalog equal to `permissionBlock('sample')`.
 */
export function permissionBlock(name: string): string {
  return [
    `  // ${name}:begin`,
    `  '${name}.notes.read': 'Read notes',`,
    `  '${name}.notes.write': 'Create notes',`,
    `  // ${name}:end`,
  ].join('\n');
}

function blockPattern(name: string): RegExp {
  return new RegExp(`^ {2}// ${name}:begin\\n[\\s\\S]*?^ {2}// ${name}:end\\n`, 'm');
}

/** The catalog source with `name`'s block added; unchanged when it has one already. */
export function withServicePermissions(source: string, name: string): string {
  if (blockPattern(name).test(source)) return source;
  const lines = source.split('\n');
  const end = lines.indexOf(END_MARKER);
  if (end === -1 || lines.includes(END_MARKER, end + 1)) {
    throw new Error(`${CATALOG_FILE} must hold the line "${END_MARKER.trim()}" exactly once`);
  }
  lines.splice(end, 0, permissionBlock(name));
  return lines.join('\n');
}

/** The catalog source without `name`'s block; unchanged when it has none. */
export function withoutServicePermissions(source: string, name: string): string {
  return source.replace(blockPattern(name), '');
}

/**
 * Applies `change` to the catalog of the repository at `root`. Returns false when there is no
 * catalog or nothing changed.
 */
export function updateCatalog(root: string, change: (source: string) => string): boolean {
  const file = path.join(root, CATALOG_FILE);
  if (!existsSync(file)) return false;
  const source = readFileSync(file, 'utf8');
  const updated = change(source);
  if (updated === source) return false;
  writeFileSync(file, updated);
  return true;
}
