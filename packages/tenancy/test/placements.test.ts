import { TENANCY_EVENTS } from '@workspace/contracts';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { PLACEMENT_CONSUMER, placementHandlers, singlePool } from '../src/index.ts';

describe('placementHandlers', () => {
  it('handles exactly the tenancy event that tells where a tenant lives', () => {
    expect(Object.keys(placementHandlers())).toEqual([TENANCY_EVENTS.tenantProvisioned]);
    expect(PLACEMENT_CONSUMER).toBe('tenancy-tenants');
  });
});

describe('singlePool', () => {
  it('gives every tenant the same pool', async () => {
    // Never connects: the pool is only handed out.
    const pool = new pg.Pool();
    const tenants = singlePool(pool);
    expect(await tenants.forTenant('1a1a1a1a-0000-4000-8000-00000000001a')).toBe(pool);
    expect(await tenants.forTenant('2b2b2b2b-0000-4000-8000-00000000002b')).toBe(pool);
    await pool.end();
  });
});
