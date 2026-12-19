import { describe, expect, it } from 'vitest';
import { infraPorts } from '../src/infra/ports.ts';
import { entitlementCliEnv, parseOperatorArgs } from '../src/web/e2e-fixtures.ts';

const TENANT = '0A0A0A0A-0000-4000-8000-00000000000A';

describe('the e2e operator', () => {
  it('reads a plan assignment, with the tenant id in lowercase', () => {
    expect(parseOperatorArgs(['plan', 'assign', '--plan', 'standard', '--tenant', TENANT])).toEqual(
      { action: 'plan-assign', tenantId: TENANT.toLowerCase(), plan: 'standard' },
    );
  });

  it.each([
    ['no arguments', []],
    ['another action', ['plan', 'remove', '--tenant', TENANT, '--plan', 'free']],
    ['a missing plan', ['plan', 'assign', '--tenant', TENANT]],
    ['a repeated option', ['plan', 'assign', '--tenant', TENANT, '--tenant', TENANT]],
    ['an unknown option', ['plan', 'assign', '--tenant', TENANT, '--force', 'free']],
    ['a tenant that is not an id', ['plan', 'assign', '--tenant', 'e2e-west', '--plan', 'free']],
    ['a plan that is not a key', ['plan', 'assign', '--tenant', TENANT, '--plan', 'Free; DROP']],
  ])('refuses %s with the usage', (_case, args) => {
    expect(() => parseOperatorArgs(args)).toThrow('Usage: e2e-operator.ts');
  });

  it("gives the entitlement CLI its app role and nothing else of .env or the caller's env", () => {
    const env = entitlementCliEnv(
      { ports: infraPorts(20000) },
      { ENTITLEMENT_APP_PASSWORD: 'fictional/entitlement', LOCAL_TEST_USER_PASSWORD: 'other' },
      { PATH: '/usr/bin', E2E_GRAFANA_PASSWORD: 'fictional-grafana' },
    );
    expect(env).toEqual({
      DATABASE_URL:
        'postgresql://entitlement_app:fictional%2Fentitlement@127.0.0.1:20432/entitlement',
      LOG_LEVEL: 'warn',
      PATH: '/usr/bin',
    });
  });

  it('names the missing password without a value', () => {
    expect(() => entitlementCliEnv({ ports: infraPorts(20000) }, {}, {})).toThrow(
      'lacks ENTITLEMENT_APP_PASSWORD',
    );
  });
});
