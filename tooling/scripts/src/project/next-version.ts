// The version the pending changesets lead to, worked out without Changesets, so that the copy drill
// compares what `pnpm changeset version` wrote with what it should have written (docs/adr/0018).
import { SEMVER } from '../service/template.ts';

const BUMPS = ['patch', 'minor', 'major'] as const;
type Bump = (typeof BUMPS)[number];

/** The largest bump any package gets in these changeset files; undefined when none names one. */
export function largestBump(changesets: readonly string[]): Bump | undefined {
  const named = changesets.flatMap((text) => {
    const [, frontMatter = ''] = text.split(/^---\r?$/m);
    return [...frontMatter.matchAll(/: *['"]?(patch|minor|major)['"]?\s*$/gm)].map(
      (match) => match[1],
    );
  });
  return BUMPS.findLast((bump) => named.includes(bump));
}

/**
 * The version after `version` with the largest bump of `changesets`: every package has the same one.
 * As in semver, a pre-release of the wanted version only loses its suffix.
 */
export function nextVersion(version: string, changesets: readonly string[]): string {
  const match = SEMVER.exec(version);
  if (match === null) throw new Error(`Not a version: ${version}`);
  const bump = largestBump(changesets);
  if (bump === undefined) return version;
  const [major = 0, minor = 0, patch = 0] = match.slice(1, 4).map(Number);
  const released = !version.includes('-');
  if (bump === 'major') {
    return `${String(major + (released || minor > 0 || patch > 0 ? 1 : 0))}.0.0`;
  }
  if (bump === 'minor') {
    return `${String(major)}.${String(minor + (released || patch > 0 ? 1 : 0))}.0`;
  }
  return `${String(major)}.${String(minor)}.${String(patch + (released ? 1 : 0))}`;
}
