import { describe, expect, it } from 'vitest';
import {
  decisionPath,
  decisionRequest,
  isPermission,
  memberAddedPayload,
  membershipAppliedPayload,
  memberRemovedPayload,
  PERMISSION_KEY,
  PERMISSION_KEYS,
  PERMISSIONS,
  SYSTEM_ROLES,
  TENANCY_EVENTS,
  tenantProvisionedPayload,
} from '../src/index.ts';

describe('permission catalog', () => {
  it('names every permission <service>.<resource>.<action> and describes it', () => {
    expect(PERMISSION_KEYS.length).toBeGreaterThan(0);
    for (const key of PERMISSION_KEYS) {
      expect(key).toMatch(PERMISSION_KEY);
      expect(PERMISSIONS[key].length).toBeGreaterThan(0);
    }
  });

  it('knows only catalog keys', () => {
    expect(isPermission('access.roles.read')).toBe(true);
    expect(isPermission('access.roles.delete-everything')).toBe(false);
    expect(isPermission('toString')).toBe(false);
  });

  it('gives the owner every permission of the catalog', () => {
    expect([...SYSTEM_ROLES.owner.permissions].sort()).toEqual([...PERMISSION_KEYS].sort());
  });
});

describe('decision API v1', () => {
  it('accepts a permission with or without a resource, and nothing else', () => {
    expect(decisionRequest.safeParse({ permission: 'access.roles.read' }).success).toBe(true);
    expect(
      decisionRequest.safeParse({
        permission: 'access.roles.read',
        resource: { type: 'note', id: '6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e06' },
      }).success,
    ).toBe(true);
    for (const invalid of [
      {},
      { permission: 'notes.read' },
      { permission: 'access.roles.read', subject: 'someone-else' },
      { permission: 'access.roles.read', resource: { type: 'Note', id: 'x' } },
      { permission: 'access.roles.read', resource: { type: 'note', id: 'a b' } },
    ]) {
      expect(decisionRequest.safeParse(invalid).success).toBe(false);
    }
  });

  it('builds the versioned decision path', () => {
    expect(decisionPath('6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e06')).toBe(
      '/v1/tenants/6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e06/decisions',
    );
  });
});

describe('tenancy events v1', () => {
  it('names every event <service>.<entity>.<fact>.v1 of the tenancy service', () => {
    for (const type of Object.values(TENANCY_EVENTS)) {
      expect(type).toMatch(/^tenancy\.[a-z]+\.[a-z]+\.v1$/);
    }
  });

  it('accepts a member with or without a system role, and only system roles', () => {
    const added = (payload: object) => memberAddedPayload.safeParse(payload).success;
    expect(added({ subject: 'user-a', version: 1, systemRole: 'owner' })).toBe(true);
    expect(added({ subject: 'user-a', version: 1 })).toBe(true);
    expect(added({ subject: 'user-a', version: 1, systemRole: 'admin' })).toBe(false);
    expect(added({ subject: 'user a', version: 1 })).toBe(false);
    expect(memberRemovedPayload.safeParse({ subject: 'user-a', version: 2 }).success).toBe(true);
    expect(
      memberRemovedPayload.safeParse({ subject: 'user-a', version: 2, extra: 1 }).success,
    ).toBe(false);
  });

  it('orders membership changes by a positive whole version, which every membership event needs', () => {
    for (const version of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1']) {
      expect(memberAddedPayload.safeParse({ subject: 'user-a', version }).success).toBe(false);
      expect(memberRemovedPayload.safeParse({ subject: 'user-a', version }).success).toBe(false);
    }
    expect(memberAddedPayload.safeParse({ subject: 'user-a' }).success).toBe(false);
    expect(memberRemovedPayload.safeParse({ subject: 'user-a' }).success).toBe(false);
  });

  it('accepts the two placements only', () => {
    expect(tenantProvisionedPayload.safeParse({ placement: 'silo' }).success).toBe(true);
    expect(tenantProvisionedPayload.safeParse({ placement: 'cloud' }).success).toBe(false);
  });

  it('answers a membership with the id of the tenancy event', () => {
    expect(
      membershipAppliedPayload.safeParse({
        subject: 'user-a',
        requestId: '6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e06',
      }).success,
    ).toBe(true);
    expect(membershipAppliedPayload.safeParse({ subject: 'user-a', requestId: 'x' }).success).toBe(
      false,
    );
  });
});
