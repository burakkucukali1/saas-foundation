import { describe, expect, it } from 'vitest';
import { nextVersion } from '../src/project/next-version.ts';

const changeset = (...bumps: string[]): string =>
  `---\n${bumps.map((bump, index) => `'@x/p${String(index)}': ${bump}\n`).join('')}---\n\nA major word: minor\n`;

describe('nextVersion', () => {
  it.each([
    ['1.2.3', ['patch'], '1.2.4'],
    ['1.2.3', ['patch', 'minor'], '1.3.0'],
    ['0.2.3', ['minor', 'major', 'patch'], '1.0.0'],
    ['1.0.0-rc.1', ['minor'], '1.0.0'],
    ['1.0.1-rc.1', ['minor'], '1.1.0'],
    ['1.0.1-rc.1', ['patch'], '1.0.1'],
    ['1.1.0-rc.1', ['major'], '2.0.0'],
  ])('takes %s with %j to %s', (version, bumps, expected) => {
    expect(
      nextVersion(
        version,
        bumps.map((bump) => changeset(bump)),
      ),
    ).toBe(expected);
    expect(nextVersion(version, [changeset(...bumps)])).toBe(expected);
  });

  it('keeps the version without a changeset, and reads none from the prose', () => {
    expect(nextVersion('1.2.3', [])).toBe('1.2.3');
    expect(nextVersion('1.2.3', ['# Changesets\n\nbump: major\n'])).toBe('1.2.3');
  });

  it('refuses what is no version', () => {
    expect(() => nextVersion('1.2', [changeset('patch')])).toThrow('Not a version');
  });
});
