import {
  ACCESS_EVENTS,
  ACCESS_EVENTS_V2,
  assignmentsChangedPayload,
  LOCALES,
  membershipAppliedPayload,
  PERMISSION_KEY,
  PERMISSION_KEYS,
  roleChangedPayload,
  assignmentsChangedV2Payload as contractAssignmentsV2,
  roleChangedV2Payload as contractV2Payload,
  SYSTEM_ROLE_KEYS,
  SYSTEM_ROLES,
} from '@workspace/contracts';
import { MAX_PAYLOAD_BYTES } from '@workspace/messaging';
import { describe, expect, it } from 'vitest';
import { ACCESS_PERMISSIONS } from '../src/application/grants.ts';
import {
  assignmentsChanged,
  assignmentsChangedV2,
  assignmentsChangedV2Payload as serviceAssignmentsV2,
  assignmentsChangedPayload as servicePayload,
  membershipApplied,
  roleChanged,
  roleChangedV2,
  roleChangedV2Payload as serviceV2Payload,
} from '../src/application/events.ts';
import {
  MAX_ROLE_PERMISSIONS,
  OWNER_ROLE,
  PERMISSION_KEY_FORM,
  type Role,
} from '../src/domain/access.ts';
import { contractsCatalog } from '../src/catalog.ts';
import { named } from './support/fixtures.ts';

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

  it('publishes role changes of version 2 of the type and payload the contract names', () => {
    const before: Role = {
      id: '0c0c0c0c-0000-4000-8000-00000000000c',
      key: 'readers',
      names: named('Readers'),
      permissions: ['access.roles.read'],
      createdAt: NOW,
    };
    const after: Role = {
      ...before,
      names: named('Managers'),
      permissions: ['access.roles.manage'],
    };
    for (const change of [
      { change: 'created', after },
      { change: 'updated', before, after },
      { change: 'deleted', before },
    ] as const) {
      const event = roleChangedV2(change, 'user-admin', 'req-1', NOW);
      expect(event.type).toBe(ACCESS_EVENTS_V2.roleChanged);
      expect(contractV2Payload.parse(event.payload)).toEqual(event.payload);
    }
  });

  it.each([
    { name: 'readers', permissions: ['access.roles.read'] },
    { name: 'Readers', permissions: ['access.roles.read'] },
    { name: 'x'.repeat(64), permissions: ['access.roles.read'] },
    { name: 'readers', names: named('Readers'), permissions: ['access.roles.read'] },
    { name: 'readers', names: { en: '' }, permissions: ['access.roles.read'] },
    { name: 'readers', names: { en: 'x'.repeat(64) }, permissions: ['access.roles.read'] },
    { name: 'readers', names: { english: 'Readers' }, permissions: ['access.roles.read'] },
    { name: 'readers', permissions: [] },
    { name: 'readers', permissions: ['a.b.c'] },
    { name: 'readers', permissions: ['access.roles'] },
    {
      name: 'readers',
      permissions: Array.from({ length: 201 }, (_, i) => `demo.r${String(i)}.read`),
    },
  ])('accepts exactly the role states the contract accepts: %j', (after) => {
    const payload = {
      roleId: '0c0c0c0c-0000-4000-8000-00000000000c',
      change: 'created',
      after,
      changedBy: 'user-a',
    };
    expect(serviceV2Payload.safeParse(payload).success).toBe(
      contractV2Payload.safeParse(payload).success,
    );
  });

  it.each([
    [
      { kind: 'tenant', roleId: '0c0c0c0c-0000-4000-8000-00000000000c' },
      { kind: 'tenant' },
      named('Readers'),
    ],
    [{ kind: 'system', key: 'owner' }, { kind: 'resource', type: 'item', id: '7' }, named('Owner')],
    // A system role the catalog dropped has no names.
    [{ kind: 'system', key: 'dropped' }, { kind: 'tenant' }, undefined],
  ] as const)(
    'publishes who gave or took the role %j, of the type and payload the contract names',
    (role, scope, names) => {
      for (const change of ['given', 'taken'] as const) {
        const assignment = { id: 'a1', subject: 'user-member', role, scope, createdAt: NOW };
        const event = assignmentsChangedV2(
          { change, assignment, role: { key: 'readers', names } },
          'user-admin',
          'req-1',
          NOW,
        );
        expect(event.type).toBe(ACCESS_EVENTS_V2.assignmentsChanged);
        expect(contractAssignmentsV2.parse(event.payload)).toEqual(event.payload);
      }
    },
  );

  it.each([
    [{}, true],
    [{ resource: { type: 'item', id: 'a.B_7:x-1' } }, true],
    [{ resource: { type: 'Item', id: '7' } }, false],
    [{ resource: { type: 'item', id: '' } }, false],
    [{ resource: { type: 'item', id: 'a b' } }, false],
    [{ resource: { type: 'item', id: 'x'.repeat(201) } }, false],
    [{ change: 'moved' }, false],
    [{ role: { key: 'Readers' } }, false],
    [{ changedBy: undefined }, false],
    [{ extra: 1 }, false],
  ])('has the rules of the contract for an assignment with %j: %s', (more, valid) => {
    const payload = {
      change: 'given',
      subject: 'user-member',
      role: { key: 'readers' },
      changedBy: 'user-admin',
      ...more,
    };
    expect(serviceAssignmentsV2.safeParse(payload).success).toBe(valid);
    expect(contractAssignmentsV2.safeParse(payload).success).toBe(valid);
  });

  it('fits the largest role change the rules allow into one event', () => {
    // The longest names (three bytes a character) and the most of the longest permission keys, before and after.
    const longest = (n: number) =>
      `${'p'.repeat(26)}${String(n).padStart(4, '0')}.${'r'.repeat(63)}.${'a'.repeat(63)}`;
    const role = (offset: number): Role => ({
      id: '0c0c0c0c-0000-4000-8000-00000000000c',
      key: `x${'y'.repeat(62)}`,
      names: named('€'.repeat(63)),
      permissions: Array.from({ length: MAX_ROLE_PERMISSIONS }, (_, i) => longest(i + offset)),
      createdAt: NOW,
    });
    const event = roleChangedV2(
      { change: 'updated', before: role(0), after: role(MAX_ROLE_PERMISSIONS) },
      'u'.repeat(255),
      'req-1',
      NOW,
    );
    expect(Buffer.byteLength(JSON.stringify(event.payload))).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
  });

  it.each([
    'access.roles.read',
    'demo.items.read',
    'a.b.c',
    `${'a'.repeat(30)}.b.c`,
    `${'a'.repeat(31)}.b.c`,
    'access.roles',
    'Access.roles.read',
  ])('knows a permission key by the contract’s form: %j', (key) => {
    expect(PERMISSION_KEY_FORM.test(key)).toBe(PERMISSION_KEY.test(key));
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

  it('knows the languages and the names of the system roles', () => {
    expect(contractsCatalog.locales()).toEqual(LOCALES);
    expect(contractsCatalog.systemRoles()).toEqual([
      { key: 'owner', names: SYSTEM_ROLES.owner.names },
    ]);
  });

  it('offers every permission of the catalog for tenant roles', () => {
    expect(contractsCatalog.permissions()).toEqual(PERMISSION_KEYS);
  });

  it('lets every member read the roles, who holds them and the members, and nothing else', () => {
    expect(contractsCatalog.memberPermissions()).toEqual([
      'access.roles.read',
      'access.assignments.read',
      'tenancy.members.read',
    ]);
  });

  it('gives the system owner every permission of the catalog, and knows no other system role', () => {
    expect(contractsCatalog.systemRolePermissions('owner')).toEqual(PERMISSION_KEYS);
    expect(contractsCatalog.systemRolePermissions('superuser')).toBeUndefined();
    expect(contractsCatalog.systemRolePermissions('toString')).toBeUndefined();
  });
});
