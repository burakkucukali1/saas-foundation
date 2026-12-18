// The release version (docs/adr/0018): a tag `v<version>` releases the workspace only when every
// workspace package has that version. Changesets keeps them at one version (`fixed`).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

/** A semantic version: `1.2.3` or `1.2.3-rc.1`, without leading zeros. */
export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const workspaceSchema = z.object({ packages: z.array(z.string()).min(1) });
const manifestSchema = z.object({ name: z.string(), version: z.string() });

/**
 * Name and version of every workspace package, from the globs in pnpm-workspace.yaml. Only `<dir>/*`
 * globs are supported; another form throws rather than skipping packages.
 */
export function workspaceVersions(root: string): Map<string, string> {
  const workspace = workspaceSchema.parse(
    parse(readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8')) as unknown,
  );
  const versions = new Map<string, string>();
  for (const glob of workspace.packages) {
    const match = /^([\w.-]+)\/\*$/.exec(glob);
    if (match?.[1] === undefined) throw new Error(`Unsupported workspace glob: ${glob}`);
    const dir = path.join(root, match[1]);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const manifest = path.join(dir, entry.name, 'package.json');
      if (!entry.isDirectory() || !existsSync(manifest)) continue;
      const { name, version } = manifestSchema.parse(
        JSON.parse(readFileSync(manifest, 'utf8')) as unknown,
      );
      versions.set(name, version);
    }
  }
  return versions;
}

/** The version a release tag stands for; throws unless every package has exactly that version. */
export function releaseVersion(tag: string, packageVersions: ReadonlyMap<string, string>): string {
  if (!tag.startsWith('v') || !SEMVER.test(tag.slice(1))) {
    throw new Error(`Not a release tag (v<major>.<minor>.<patch>): ${tag}`);
  }
  const version = tag.slice(1);
  if (packageVersions.size === 0) throw new Error('No workspace packages found');
  const other = [...packageVersions].filter(([, packageVersion]) => packageVersion !== version);
  if (other.length > 0) {
    const shown = other.slice(0, 3).map(([name, packageVersion]) => `${name}@${packageVersion}`);
    const more =
      other.length > shown.length ? ` and ${String(other.length - shown.length)} more` : '';
    throw new Error(
      `Tag ${tag} does not match the workspace version: ${shown.join(', ')}${more}. Run \`pnpm changeset version\` and merge it first.`,
    );
  }
  return version;
}
