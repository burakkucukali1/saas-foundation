import type { AddressInfo } from 'node:net';
import { createLogger } from '@workspace/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { entitlementUseCases } from '../src/application/entitlements.ts';
import { createServiceApp } from '../src/presentation/http/app.ts';
import { bearer, fakeAccessClient, fakeVerifier, serviceBearer } from './support/fake-access.ts';
import { inMemoryEntitlements } from './support/in-memory-entitlement-store.ts';

// The operator's operations over HTTP (docs/adr/0038): only the operator's own client gets an
// answer, and each action is recorded with it. Every test starts its own service.

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const NOW = new Date('2026-12-28T10:00:00.000Z');
const OWNER = 'user-owner';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function world() {
  const memory = inMemoryEntitlements();
  // The owner may do everything in the tenant: a user's permissions never reach these operations.
  const access = fakeAccessClient(() => true);
  const app = createServiceApp({
    logger: createLogger({ name: 'entitlement-test', level: 'silent' }),
    entitlements: entitlementUseCases({ store: memory.store, clock: () => NOW }),
    verifier: fakeVerifier,
    access,
    readiness: {},
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  closers.push(
    () =>
      new Promise((resolve) =>
        server.close(() => {
          resolve();
        }),
      ),
  );
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const show = (headers: Record<string, string> = serviceBearer('operator')) =>
    fetch(`${base}/operator/tenants/${TENANT}/entitlements`, { headers });
  const change = (plan: unknown, headers: Record<string, string> = serviceBearer('operator')) =>
    fetch(`${base}/operator/tenants/${TENANT}/plan`, {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ plan }),
    });
  const types = () => memory.events.map(({ event }) => event.type);
  return { memory, access, base, show, change, types };
}

describe("the operator's operations", () => {
  it("shows the tenant's plan and usage, and records that it did", async () => {
    const { show, memory } = await world();
    const response = await show();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      plan: { key: 'free', name: 'Free' },
      meters: expect.arrayContaining([
        expect.objectContaining({ meter: 'members', limit: 3 }),
      ]) as unknown,
    });
    expect(
      memory.events.map(({ tenantId, event }) => [
        tenantId,
        event.type,
        event.payload,
        event.occurredAt,
      ]),
    ).toEqual([
      [
        TENANT,
        'entitlement.operator.acted.v1',
        { action: 'plan.show', operator: 'operator-service' },
        NOW,
      ],
    ]);
  });

  it('changes the plan, with the plan change and the record of the action in one write', async () => {
    const { change, memory, types } = await world();
    const response = await change('team');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ plan: 'team', previousPlan: 'free', changed: true });
    expect(memory.tenant(TENANT).planKey).toBe('team');
    expect(types()).toEqual(['entitlement.plan.changed.v1', 'entitlement.operator.acted.v1']);
    expect(memory.events[0]?.event.payload).toMatchObject({
      actor: { kind: 'operator', operator: 'operator-service' },
    });
    const [changed, acted] = memory.events.map(({ event }) => event.correlationId);
    expect(acted).toBe(changed);
  });

  it('records the action also when the tenant was on that plan already', async () => {
    const { change, types } = await world();
    await change('team');
    const again = await change('team');
    expect(await again.json()).toEqual({ plan: 'team', previousPlan: 'team', changed: false });
    expect(types()).toEqual([
      'entitlement.plan.changed.v1',
      'entitlement.operator.acted.v1',
      'entitlement.operator.acted.v1',
    ]);
  });

  it('answers 422 for a plan the catalog does not have, and records nothing', async () => {
    const { change, types } = await world();
    expect((await change('gold')).status).toBe(422);
    expect((await change('Not A Plan')).status).toBe(400);
    expect(types()).toEqual([]);
  });

  it('answers nothing and changes nothing when the record cannot be written', async () => {
    const { show, change, memory, types } = await world();
    memory.faults.recording = true;
    const shown = await show();
    expect(shown.status).toBe(500);
    expect(await shown.text()).not.toContain('"plan"');
    expect((await change('team')).status).toBe(500);
    expect(memory.tenant(TENANT).planKey).toBeUndefined();
    expect(types()).toEqual([]);
  });

  it('answers 400 for a tenant id that is not a UUID', async () => {
    const { base, types } = await world();
    const response = await fetch(`${base}/operator/tenants/atlas/entitlements`, {
      headers: serviceBearer('operator'),
    });
    expect(response.status).toBe(400);
    expect(types()).toEqual([]);
  });
});

describe("who may call the operator's operations", () => {
  it('refuses a user who may do everything in the tenant, and changes nothing', async () => {
    const { show, change, memory, types } = await world();
    expect((await show(bearer(OWNER))).status).toBe(403);
    expect((await change('team', bearer(OWNER))).status).toBe(403);
    expect(memory.tenant(TENANT).planKey).toBeUndefined();
    expect(types()).toEqual([]);
  });

  it("refuses another service's own token, and changes nothing", async () => {
    const { show, change, memory, types } = await world();
    expect((await show(serviceBearer('tenancy'))).status).toBe(403);
    expect((await change('team', serviceBearer('billing'))).status).toBe(403);
    expect(memory.tenant(TENANT).planKey).toBeUndefined();
    expect(types()).toEqual([]);
  });

  it('answers 401 without a token', async () => {
    const { show, change, types } = await world();
    expect((await show({})).status).toBe(401);
    expect((await change('team', {})).status).toBe(401);
    expect(types()).toEqual([]);
  });
});
