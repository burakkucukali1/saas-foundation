// Container images of the platform services and their release version (docs/adr/0018).
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * The services whose images are built, scanned and released: every directory under `services/`
 * with a Dockerfile. The sample (`examples/`) is never released.
 */
export function releaseServices(repoRoot: string): string[] {
  const dir = path.join(repoRoot, 'services');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(dir, entry.name, 'Dockerfile')))
    .map((entry) => entry.name)
    .sort();
}

/** Local image tag of a service, for the build and the scan. */
export function localImage(project: string, service: string, version: string): string {
  return `${project}-${service}:${version}`;
}

const OWNER = /^[a-z0-9](?:[a-z0-9-]{0,38})$/;

/** `ghcr.io/<owner>/<project>-<service>:<version>`; GHCR wants the owner in lower case. */
export function registryImage(
  owner: string,
  project: string,
  service: string,
  version: string,
): string {
  const lower = owner.toLowerCase();
  if (!OWNER.test(lower)) throw new Error(`Not a GitHub owner name: ${owner}`);
  return `ghcr.io/${lower}/${localImage(project, service, version)}`;
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/**
 * The version a release tag stands for. The tag must be `v<version>` and every workspace package
 * must have that version: Changesets keeps them all at one version (`fixed` in .changeset/config.json).
 */
export function releaseVersion(tag: string, packageVersions: ReadonlyMap<string, string>): string {
  if (!tag.startsWith('v') || !SEMVER.test(tag.slice(1))) {
    throw new Error(`Not a release tag (v<major>.<minor>.<patch>): ${tag}`);
  }
  const version = tag.slice(1);
  if (packageVersions.size === 0) throw new Error('No workspace packages found');
  const other = [...packageVersions].filter(([, packageVersion]) => packageVersion !== version);
  if (other.length > 0) {
    const list = other.map(([name, packageVersion]) => `${name}@${packageVersion}`).join(', ');
    throw new Error(
      `Tag ${tag} does not match the workspace version: ${list}. Run \`pnpm changeset version\` and merge it first.`,
    );
  }
  return version;
}
