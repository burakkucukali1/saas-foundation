import {
  ACCESS_EVENTS,
  assignmentsChangedPayload,
  membershipAppliedPayload,
  PERMISSION_KEYS,
  roleChangedPayload,
  SYSTEM_ROLE_KEYS,
} from '@workspace/contracts';
import { describe, expect, it } from 'vitest';
import { ACCESS_PERMISSIONS } from '../src/application/access.ts';
import {
  assignmentsChanged,
  assignmentsChangedPayload as servicePayload,
  membershipApplied,
  roleChanged,
} from '../src/application/events.ts';
import { OWNER_ROLE } from '../src/domain/access.ts';
import { contractsCatalog } from '../src/catalog.ts';

// The application layer cannot import @workspace/contracts; these tests keep its copies in step.

const NOW = new Date('2026-12-15T10:00:00.000Z');

describe('the access contract', () => {
  it('publishes events of the types and payloads the contract names', () => {
    const assignments = assignmentsChanged('user-member', 'req-1', NOW);
    const role = roleChanged('0c0c0c0c-0000-4000-8000-00000000000c', 'req-1', NOW);
    expect(assignments.type).toBe(ACCESS_EVENTS.assignmentsChanged);
    expect(role.type).toBe(ACCESS_EVENTS.roleChanged);
    expect(assignmentsChangedPayload.parse(assignments.payload)).toEqual(assignments.payload);
    expect(roleChangedPayload.parse(role.payload)).toEqual(role.payload);
    const applied = membershipApplied(
      'user-member',
      '7c7c7c7c-0000-4000-8000-00000000007c',
      'req-1',
      NOW,
    );
    expect(applied.type).toBe(ACCESS_EVENTS.membershipApplied);
    expect(membershipAppliedPayload.parse(applied.payload)).toEqual(applied.payload);
  });

  it.each([
    'user-member',
    '0a0a0a0a-0000-4000-8000-00000000000a',
    '',
    'has space',
    'new\nline',
    'x'.repeat(256),
    'ümlaut',
  ])('accepts exactly the subjects the contract accepts: %j', (subject) => {
    expect(servicePayload.safeParse({ subject }).success).toBe(
      assignmentsChangedPayload.safeParse({ subject }).success,
    );
  });

  it('knows the system owner role by the catalog’s key', () => {
    expect(SYSTEM_ROLE_KEYS).toContain(OWNER_ROLE);
  });

  it('checks only permissions of the catalog', () => {
    for (const permission of Object.values(ACCESS_PERMISSIONS)) {
      expect(contractsCatalog.isPermission(permission)).toBe(true);
    }
  });

  it('offers every permission of the catalog for tenant roles', () => {
    expect(contractsCatalog.permissions()).toEqual(PERMISSION_KEYS);
  });

  it('gives the system owner every permission of the catalog, and knows no other system role', () => {
    expect(contractsCatalog.systemRolePermissions('owner')).toEqual(PERMISSION_KEYS);
    expect(contractsCatalog.systemRolePermissions('superuser')).toBeUndefined();
    expect(contractsCatalog.systemRolePermissions('toString')).toBeUndefined();
  });
});
