import {
  BILLING_EVENTS,
  ENTITLEMENT_KEY,
  PERMISSION_KEYS,
  subscriptionChangedPayload,
} from '@workspace/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as events from '../src/application/events.ts';
import { BILLING_PLAN_KEYS, BILLING_PLANS } from '../src/domain/billing.ts';
import { billingOperations } from '../src/presentation/http/operations.ts';

// The application layer cannot import @workspace/contracts; these tests keep its copies in step.

describe('the copies of the billing contract v1', () => {
  it('publish the event type of the contract', () => {
    expect(events.SUBSCRIPTION_CHANGED).toBe(BILLING_EVENTS.subscriptionChanged);
  });

  it('have the payload schema of the contract', () => {
    expect(z.toJSONSchema(events.subscriptionChangedPayload)).toEqual(
      z.toJSONSchema(subscriptionChangedPayload),
    );
  });

  it('name entitlement plans of the key form events carry', () => {
    for (const plan of BILLING_PLAN_KEYS) {
      expect(BILLING_PLANS[plan].entitlementPlan).toMatch(ENTITLEMENT_KEY);
    }
  });
});

describe('the permissions of the operations', () => {
  it('are all in the catalog, and the catalog has none of this service the operations miss', () => {
    const used = new Set<string>(billingOperations.map(({ permission }) => permission));
    const catalog = PERMISSION_KEYS.filter((key) => key.startsWith('billing.'));
    expect([...used].sort()).toEqual([...catalog].sort());
  });
});
