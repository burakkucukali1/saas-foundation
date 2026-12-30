import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { realmFile } from '../src/infra/keycloak-realm.ts';
import {
  readRealmSecurity,
  RECOVERY_CODE_STEP,
  recoveryCodeStep,
} from '../src/infra/keycloak-two-factor.ts';
import { readConfig } from '../src/project/names.ts';

const ROOT = path.join(import.meta.dirname, '..', '..', '..');

const security = {
  bruteForceProtected: true,
  failureFactor: 10,
  eventsEnabled: true,
  eventsExpiration: 604_800,
  enabledEventTypes: ['UPDATE_CREDENTIAL', 'REMOVE_CREDENTIAL'],
};

describe('what two-factor authentication needs of the realm (docs/adr/0053)', () => {
  it('is in the realm file: a limit on failed attempts, and events of credential changes only', () => {
    const file = realmFile(ROOT, readConfig(ROOT).name);
    expect(readRealmSecurity(JSON.parse(readFileSync(file, 'utf8')))).toEqual(security);
  });

  it.each([
    ['no limit on failed attempts', { bruteForceProtected: false }],
    ['a limit that is none', { failureFactor: 1000 }],
    ['no events', { eventsEnabled: false }],
    ['events of every sign-in', { enabledEventTypes: ['LOGIN', 'UPDATE_CREDENTIAL'] }],
    ['events kept without an end', { eventsExpiration: 0 }],
  ])('refuses a realm file with %s', (_case, change) => {
    expect(() => readRealmSecurity({ ...security, ...change })).toThrow();
  });

  it('turns the recovery code step into an alternative, and leaves one that is', () => {
    const step = { id: 'step', providerId: RECOVERY_CODE_STEP, requirement: 'DISABLED', level: 2 };
    const other = { id: 'other', requirement: 'CONDITIONAL' };
    expect(recoveryCodeStep([other, step])).toEqual({ ...step, requirement: 'ALTERNATIVE' });
    expect(recoveryCodeStep([{ ...step, requirement: 'ALTERNATIVE' }])).toBeUndefined();
    expect(() => recoveryCodeStep([other])).toThrow(RECOVERY_CODE_STEP);
  });

  it('is applied by infra:up after the containers are up, which fails when it fails', () => {
    const cli = readFileSync(
      path.join(ROOT, 'tooling', 'scripts', 'src', 'infra', 'infra-cli.ts'),
      'utf8',
    );
    const up = cli.slice(cli.indexOf("case 'up':"), cli.indexOf("case 'check':"));
    const applied = up.indexOf('if (applyTwoFactor(context) !== 0) {');
    expect(applied).toBeGreaterThan(up.indexOf("compose(context, ['up'"));
    expect(up.slice(applied)).toMatch(/^[^}]*process\.exit\(1\)/);
  });
});
