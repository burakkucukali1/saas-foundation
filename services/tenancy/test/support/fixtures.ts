import type { Tenant } from '../../src/domain/tenant.ts';

// Fictional tenants and users, shared by the unit and integration tests.

export const ALICE = 'a11ce000-0000-4000-8000-000000000001';
export const BOB = 'b0b00000-0000-4000-8000-000000000002';
export const NOBODY = 'n0b0d700-0000-4000-8000-000000000003';

export const ATLAS: Tenant = {
  id: '0a0a0a0a-0000-4000-8000-00000000000a',
  slug: 'atlas-works',
  name: 'Atlas Works',
  placement: 'pool',
  createdAt: new Date('2026-12-15T10:00:00.000Z'),
};

export const BOREAS: Tenant = {
  id: '0b0b0b0b-0000-4000-8000-00000000000b',
  slug: 'boreas-lab',
  name: 'Boreas Lab',
  placement: 'silo',
  createdAt: new Date('2026-12-15T11:00:00.000Z'),
};

/** Alice belongs to both tenants, Bob to Boreas only, Nobody to none. */
export const MEMBERSHIPS = [
  { tenantId: ATLAS.id, subject: ALICE },
  { tenantId: BOREAS.id, subject: ALICE },
  { tenantId: BOREAS.id, subject: BOB },
] as const;
