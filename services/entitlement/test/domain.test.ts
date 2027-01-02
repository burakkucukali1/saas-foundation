import { serviceClientId } from '@workspace/auth';
import { ENTITLEMENT_KEY } from '@workspace/contracts';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLAN,
  FEATURE_KEYS,
  isFeature,
  isMeter,
  isPlanKey,
  METER_KEYS,
  METERS,
  PLAN_KEYS,
  planOf,
  PLANS,
} from '../src/domain/catalog.ts';
import {
  consume,
  gaugeReachedLimit,
  MAX_QUANTITY,
  monthlyPeriodStart,
  planChangeReachedLimit,
  UsageRuleError,
} from '../src/domain/usage.ts';

describe('the plan catalog', () => {
  it('names plans, features and meters with keys events can carry', () => {
    for (const key of [...PLAN_KEYS, ...FEATURE_KEYS, ...METER_KEYS]) {
      expect(key).toMatch(ENTITLEMENT_KEY);
    }
    for (const key of PLAN_KEYS) expect(PLANS[key].key).toBe(key);
  });

  it('gives every plan a limit for every meter, and only features of the catalog', () => {
    for (const key of PLAN_KEYS) {
      expect(Object.keys(PLANS[key].limits).sort()).toEqual([...METER_KEYS].sort());
      for (const feature of PLANS[key].features) expect(isFeature(feature)).toBe(true);
    }
  });

  it('names a service that can have an identity as the recorder of every monthly meter', () => {
    for (const key of METER_KEYS) {
      const meter = METERS[key];
      if (meter.kind !== 'monthly') continue;
      expect(() => serviceClientId(meter.recordedBy)).not.toThrow();
      // Clients of this form that measure nothing (docs/adr/0038, 0052).
      expect(['operator', 'directory']).not.toContain(meter.recordedBy);
    }
  });

  it('puts a tenant without a plan, or on a removed one, on the default plan', () => {
    expect(isPlanKey(DEFAULT_PLAN)).toBe(true);
    expect(planOf(undefined).key).toBe(DEFAULT_PLAN);
    expect(planOf('retired-plan').key).toBe(DEFAULT_PLAN);
    expect(planOf('standard').key).toBe('standard');
  });

  it('knows only its own keys, not inherited object properties', () => {
    expect(isPlanKey('toString')).toBe(false);
    expect(isMeter('constructor')).toBe(false);
    expect(isFeature('__proto__')).toBe(false);
  });
});

describe('consuming a meter', () => {
  it('grants usage up to the limit and reports reaching it once', () => {
    expect(consume(0, 2, 3)).toEqual({ kind: 'granted', used: 2, reachedLimit: false });
    expect(consume(2, 1, 3)).toEqual({ kind: 'granted', used: 3, reachedLimit: true });
  });

  it('refuses all of a quantity that would pass the limit, recording nothing', () => {
    expect(consume(2, 2, 3)).toEqual({ kind: 'exceeded', used: 2, limit: 3 });
    expect(consume(3, 1, 3)).toEqual({ kind: 'exceeded', used: 3, limit: 3 });
  });

  it('never refuses an unlimited meter', () => {
    expect(consume(10 ** 12, MAX_QUANTITY, null)).toEqual({
      kind: 'granted',
      used: 10 ** 12 + MAX_QUANTITY,
      reachedLimit: false,
    });
  });

  it("refuses any usage when a lowered plan's limit is below what was used", () => {
    expect(consume(5, 1, 3)).toEqual({ kind: 'exceeded', used: 5, limit: 3 });
  });

  it('refuses usage that would pass the largest amount the service can count', () => {
    expect(() => consume(Number.MAX_SAFE_INTEGER, 1, null)).toThrow(UsageRuleError);
  });

  it.each([0, -1, 1.5, MAX_QUANTITY + 1, Number.NaN])('rejects the quantity %d', (quantity) => {
    expect(() => consume(0, quantity, 10)).toThrow(UsageRuleError);
  });
});

describe('gauges and periods', () => {
  it('reports a gauge reaching its limit only when it crosses it from below', () => {
    expect(gaugeReachedLimit(2, 3, 3)).toBe(true);
    expect(gaugeReachedLimit(3, 4, 3)).toBe(false);
    expect(gaugeReachedLimit(4, 3, 3)).toBe(false);
    expect(gaugeReachedLimit(1, 2, 3)).toBe(false);
    expect(gaugeReachedLimit(10, 11, null)).toBe(false);
  });

  it('reports a plan change reaching a limit only when the usage was below the old one', () => {
    expect(planChangeReachedLimit(5, 25, 3)).toBe(true);
    expect(planChangeReachedLimit(3, 25, 3)).toBe(true);
    expect(planChangeReachedLimit(5, null, 3)).toBe(true);
    expect(planChangeReachedLimit(2, 25, 3)).toBe(false);
    // Over the old limit already: reported when it was reached, not again.
    expect(planChangeReachedLimit(30, 25, 3)).toBe(false);
    expect(planChangeReachedLimit(25, 25, 3)).toBe(false);
    expect(planChangeReachedLimit(5, 3, null)).toBe(false);
  });

  it('starts a monthly period on the first day of the month in UTC', () => {
    expect(monthlyPeriodStart(new Date('2026-12-31T23:59:59.999Z'))).toBe('2026-12-01');
    expect(monthlyPeriodStart(new Date('2027-01-01T00:00:00.000Z'))).toBe('2027-01-01');
    // 00:30 on 1 March in UTC+01:00 is still February in UTC.
    expect(monthlyPeriodStart(new Date('2027-03-01T00:30:00.000+01:00'))).toBe('2027-02-01');
  });
});
