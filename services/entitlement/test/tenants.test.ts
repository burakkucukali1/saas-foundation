import { parseEnvelope, type HandlerContext } from '@workspace/messaging';
import { describe, expect, it } from 'vitest';
import { tenantUseCases, type TenantWriter } from '../src/application/tenants.ts';
import type { PlanKey } from '../src/domain/catalog.ts';
import { tenantHandlers } from '../src/presentation/messaging/tenant-handlers.ts';

// The provisioned event (docs/adr/0039): a self-service tenant starts on the self-service plan,
// unless it has a plan already; an operator's tenant is left as it is. The writer is faked here and
// tested on PostgreSQL in test-integration/.

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';

function writer(hasPlan = false): TenantWriter & { readonly asked: PlanKey[] } {
  const asked: PlanKey[] = [];
  return {
    asked,
    startOn(plan) {
      asked.push(plan);
      return Promise.resolve(!hasPlan);
    },
  };
}

function envelope(payload: unknown) {
  return parseEnvelope(
    Buffer.from(
      JSON.stringify({
        id: '0f000000-0000-4000-8000-000000000001',
        type: 'tenancy.tenant.provisioned.v1',
        tenantId: TENANT,
        correlationId: 'evt-correlated',
        occurredAt: '2026-12-28T10:00:00.000Z',
        payload,
      }),
    ),
  );
}

// The handler passes the client through to writerFor only.
const context: HandlerContext = {
  client: Object.create(null) as HandlerContext['client'],
  logger: Object.create(null) as HandlerContext['logger'],
};

describe('a provisioned tenant', () => {
  it('starts on the solo plan when a user made it for themselves', async () => {
    const tenantWriter = writer();
    expect(await tenantUseCases().tenantProvisioned(tenantWriter, { origin: 'self-service' })).toBe(
      'solo',
    );
    expect(tenantWriter.asked).toEqual(['solo']);
  });

  it('keeps the plan it has already', async () => {
    const tenantWriter = writer(true);
    expect(
      await tenantUseCases().tenantProvisioned(tenantWriter, { origin: 'self-service' }),
    ).toBeUndefined();
    // Asked once; the store decides, in the same statement, whether there is a plan already.
    expect(tenantWriter.asked).toEqual(['solo']);
  });

  it.each([['operator' as const], [undefined]])(
    "is left on the default plan when it is an operator's (%s)",
    async (origin) => {
      const tenantWriter = writer();
      expect(await tenantUseCases().tenantProvisioned(tenantWriter, { origin })).toBeUndefined();
      expect(tenantWriter.asked).toEqual([]);
    },
  );

  it('is read from the event with its tenant, also from an event that names no origin', async () => {
    const seen: { tenantId: string | undefined; origin: string | undefined }[] = [];
    // Which tenant each writer was made for, so the test sees the one the use case was given.
    const tenantOf = new Map<TenantWriter, string>();
    const handlers = tenantHandlers(
      {
        tenantProvisioned: (used, tenant) => {
          seen.push({ tenantId: tenantOf.get(used), origin: tenant.origin });
          return Promise.resolve(undefined);
        },
      },
      (_client, tenantId) => {
        const made = writer();
        tenantOf.set(made, tenantId);
        return made;
      },
    );
    const handler = handlers['tenancy.tenant.provisioned.v1'];
    if (handler === undefined) throw new Error('no handler for the provisioned event');
    await handler.process(envelope({ placement: 'pool', origin: 'self-service' }), context);
    await handler.process(envelope({ placement: 'silo' }), context);
    expect(seen).toEqual([
      { tenantId: TENANT, origin: 'self-service' },
      { tenantId: TENANT, origin: undefined },
    ]);
  });
});
