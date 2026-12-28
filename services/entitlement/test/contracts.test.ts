import {
  ENTITLEMENT_EVENTS,
  ENTITLEMENT_KEY,
  entitlementOperatorActionPayload,
  limitReachedPayload,
  PERMISSION_KEYS,
  planChangedPayload,
} from '@workspace/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as events from '../src/application/events.ts';
import { entitlementOperations } from '../src/presentation/http/operations.ts';

// The application layer cannot import @workspace/contracts; these tests keep its copies in step.

describe('the copies of the entitlement contract v1', () => {
  it('publish the event types of the contract', () => {
    expect(events.PLAN_CHANGED).toBe(ENTITLEMENT_EVENTS.planChanged);
    expect(events.LIMIT_REACHED).toBe(ENTITLEMENT_EVENTS.limitReached);
    expect(events.OPERATOR_ACTED).toBe(ENTITLEMENT_EVENTS.operatorActed);
  });

  it("has the operator action's payload schema of the contract (docs/adr/0038)", () => {
    expect(z.toJSONSchema(events.operatorActedPayload)).toEqual(
      z.toJSONSchema(entitlementOperatorActionPayload),
    );
  });

  it('have the payload schemas of the contract', () => {
    expect(z.toJSONSchema(events.planChangedPayload)).toEqual(z.toJSONSchema(planChangedPayload));
    expect(z.toJSONSchema(events.limitReachedPayload)).toEqual(z.toJSONSchema(limitReachedPayload));
    expect(z.toJSONSchema(events.planChangedPayload)).toMatchObject({
      properties: { plan: { pattern: ENTITLEMENT_KEY.source } },
    });
  });
});

describe('the permissions of the operations', () => {
  it('are all in the catalog, and the catalog has none of this service the operations miss', () => {
    const used = new Set<string>(entitlementOperations.map(({ permission }) => permission));
    const catalog = PERMISSION_KEYS.filter((key) => key.startsWith('entitlement.'));
    expect([...used].sort()).toEqual([...catalog].sort());
  });
});
