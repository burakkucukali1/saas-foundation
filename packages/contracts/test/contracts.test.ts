import { describe, expect, it } from 'vitest';
import {
  decisionPath,
  decisionRequest,
  isPermission,
  PERMISSION_KEY,
  PERMISSION_KEYS,
  PERMISSIONS,
  SYSTEM_ROLES,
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
