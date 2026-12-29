// Checks GitHub Actions workflows and Dockerfiles: least-privilege permissions (read-only at the top
// level; writes only in jobs of tag-push workflows, docs/adr/0018), every `uses:` pinned by SHA, and
// every base image pinned by digest.
import { parse } from 'yaml';
import { RUNTIME_STAGE } from './images.ts';

const SHA_PINNED_ACTION = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/;
const DIGEST_PINNED_DOCKER = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;

export function isPinned(uses: string): boolean {
  return uses.startsWith('./') || SHA_PINNED_ACTION.test(uses) || DIGEST_PINNED_DOCKER.test(uses);
}

function collectUses(node: unknown, found: string[]): void {
  if (Array.isArray(node)) {
    for (const item of node) collectUses(item, found);
  } else if (typeof node === 'object' && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'uses' && typeof value === 'string') found.push(value);
      else collectUses(value, found);
    }
  }
}

/** The only scopes a release job may write (docs/adr/0018): the GitHub release and GHCR. */
const RELEASE_WRITES: ReadonlySet<string> = new Set(['contents', 'packages']);
const LEVELS: ReadonlySet<unknown> = new Set(['read', 'write', 'none']);

/**
 * Problems of one `permissions` value. It fails closed: anything but `read-all` or a flat map of
 * read, write and none is refused. Writes need `writeAllowed`, and only to RELEASE_WRITES.
 */
function permissionProblems(where: string, permissions: unknown, writeAllowed: boolean): string[] {
  if (permissions === undefined || permissions === 'read-all') return [];
  if (permissions === 'write-all') return [`${where}: "write-all" is not allowed`];
  if (typeof permissions !== 'object' || permissions === null || Array.isArray(permissions)) {
    return [`${where}: permissions must be read-all or a map of scopes`];
  }
  const problems: string[] = [];
  for (const [scope, level] of Object.entries(permissions)) {
    if (!LEVELS.has(level)) {
      problems.push(`${where}: permission "${scope}" must be read, write or none`);
    } else if (level === 'write' && !writeAllowed) {
      problems.push(
        `${where} has write permissions, but the workflow does not run on tag pushes only`,
      );
    } else if (level === 'write' && !RELEASE_WRITES.has(scope)) {
      problems.push(`${where}: "${scope}: write" is not allowed; only contents and packages`);
    }
  }
  return problems;
}

/** YAML merge keys (`<<`) would hide permissions from this check; GitHub needs none. */
function mergeKeyProblems(fileName: string, node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap((item) => mergeKeyProblems(fileName, item));
  if (typeof node !== 'object' || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) => [
    ...(key === '<<' ? [`${fileName}: YAML merge keys (<<) are not allowed`] : []),
    ...mergeKeyProblems(fileName, value),
  ]);
}

/** True when only a pushed tag starts the workflow: no branch, pull request or manual trigger. */
export function tagPushOnly(on: unknown): boolean {
  if (typeof on !== 'object' || on === null || Array.isArray(on)) return false;
  const triggers: [string, unknown][] = Object.entries(on);
  const [trigger] = triggers;
  if (triggers.length !== 1 || trigger === undefined) return false;
  const [name, push] = trigger;
  if (name !== 'push' || typeof push !== 'object' || push === null) return false;
  const filters = Object.keys(push);
  return filters.includes('tags') && !filters.some((key) => key.startsWith('branches'));
}

/**
 * Write permissions (docs/adr/0018) only in jobs of a workflow that a pushed tag alone starts, never
 * at the top level: a pull request or branch push must never run with them.
 */
function checkWritePermissions(fileName: string, mapping: object): string[] {
  const workflow: Record<string, unknown> = Object.fromEntries(Object.entries(mapping));
  const problems = permissionProblems(`${fileName}: top level`, workflow['permissions'], false).map(
    (problem) => `${problem} (top-level permissions must be read-only; grant write per job)`,
  );
  const jobs = workflow['jobs'];
  if (typeof jobs !== 'object' || jobs === null) return problems;
  const tagOnly = tagPushOnly(workflow['on']);
  for (const [name, job] of Object.entries(jobs)) {
    const permissions =
      typeof job === 'object' && job !== null
        ? (job as Record<string, unknown>)['permissions']
        : undefined;
    problems.push(...permissionProblems(`${fileName}: job "${name}"`, permissions, tagOnly));
  }
  return problems;
}

/** Problems in one workflow file's YAML text. Empty means the workflow passes. */
export function checkWorkflow(fileName: string, text: string): string[] {
  const workflow = parse(text) as unknown;
  if (typeof workflow !== 'object' || workflow === null) return [`${fileName}: not a YAML mapping`];
  const problems: string[] = [];
  const permissions = (workflow as Record<string, unknown>)['permissions'];
  if (permissions === undefined) {
    problems.push(
      `${fileName}: missing top-level "permissions" (set least privilege, e.g. contents: read)`,
    );
  } else if (permissions === 'write-all') {
    problems.push(`${fileName}: top-level "permissions: write-all" is not allowed`);
  }
  problems.push(...checkWritePermissions(fileName, workflow));
  problems.push(...mergeKeyProblems(fileName, workflow));
  const uses: string[] = [];
  collectUses(workflow, uses);
  for (const reference of uses) {
    if (!isPinned(reference)) {
      problems.push(
        `${fileName}: "${reference}" must be pinned to a full commit SHA (or image digest)`,
      );
    }
  }
  return problems;
}

const DIGEST_PINNED_IMAGE = /@sha256:[0-9a-f]{64}$/;

const FROM_LINE = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?\s*$/i;
const APK_UPGRADE = /^\s*RUN\s+apk\s+upgrade\s+--no-cache\s*$/;

/**
 * Problems of a Dockerfile:
 * - every base image must be pinned by digest, except earlier build stages and `scratch`;
 * - the final stage is named `runtime`, which the scan builds without the cache (docs/adr/0047);
 * - an Alpine final stage first runs `apk upgrade --no-cache`, for Alpine's security fixes released
 *   after its pinned base was built.
 * Line continuations are not expected in FROM lines.
 */
export function checkDockerfile(fileName: string, text: string): string[] {
  const stages = new Set<string>(['scratch']);
  const problems: string[] = [];
  let final: { image: string; stage?: string; firstRun?: string } | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (final !== undefined && final.firstRun === undefined && /^\s*RUN\s/.test(line)) {
      final.firstRun = line;
    }
    const match = FROM_LINE.exec(line);
    if (match?.[1] === undefined) continue;
    const image = match[1];
    if (!stages.has(image.toLowerCase()) && !DIGEST_PINNED_IMAGE.test(image)) {
      problems.push(`${fileName}: base image "${image}" must be pinned by digest (@sha256:...)`);
    }
    if (match[2] !== undefined) stages.add(match[2].toLowerCase());
    final = { image, ...(match[2] === undefined ? {} : { stage: match[2].toLowerCase() }) };
  }
  if (final === undefined) return problems;
  if (final.stage !== RUNTIME_STAGE) {
    problems.push(
      `${fileName}: the final stage must be named "${RUNTIME_STAGE}" (FROM ... AS ${RUNTIME_STAGE})`,
    );
  }
  if (/alpine/i.test(final.image) && !APK_UPGRADE.test(final.firstRun ?? '')) {
    problems.push(`${fileName}: the final stage's first RUN must be "apk upgrade --no-cache"`);
  }
  return problems;
}
