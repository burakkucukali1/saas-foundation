// Container images of the platform services and their release version (docs/adr/0018).
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { SEMVER } from './release.ts';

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

/** The image tag of a build that is scanned but never pushed. */
export const CI_VERSION = 'ci';

/**
 * The image tag for a command: `scan` without a version builds the `ci` tag; `push` needs a release
 * version, so a `ci` image is never published.
 */
export function imageVersion(value: string | undefined, mode: 'scan' | 'push'): string {
  if (value === undefined) {
    if (mode === 'push') throw new Error('--version is required');
    return CI_VERSION;
  }
  if (!SEMVER.test(value)) throw new Error(`Not a release version: ${value}`);
  return value;
}

/**
 * Whether `docker manifest inspect <image>` found the image: exit 0 means published, a "not found"
 * answer means absent. Anything else (no login, no permission, no network) throws: an unanswered
 * question must not read as "not published" and let a push replace a released version.
 */
export function publishedState(status: number | null, stderr: string): 'published' | 'absent' {
  if (status === 0) return 'published';
  if (/manifest unknown|no such manifest|not found/i.test(stderr)) return 'absent';
  throw new Error(`Could not ask the registry whether the image exists: ${stderr.trim()}`);
}

/**
 * The name of every image's final stage (docs/adr/0047). The scan builds it without the build
 * cache, so its `apk upgrade` always fetches Alpine's current packages.
 */
export const RUNTIME_STAGE = 'runtime';

/** The `docker build` arguments of a service image for the scan, the earlier stages cached. */
export function scanBuildArgs(
  dockerfile: string,
  image: string,
  labels: readonly string[],
): string[] {
  return [
    'build',
    '-f',
    dockerfile,
    '--no-cache-filter',
    RUNTIME_STAGE,
    '-t',
    image,
    ...labels,
    '.',
  ];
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
