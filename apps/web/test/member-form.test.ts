import { describe, expect, it } from 'vitest';
import { roleChoices, roleFromValue, roleLabel, roleValue } from '../src/lib/member-form.ts';
import { memberRoleSchema, newMemberSchema } from '../src/lib/tenant-schemas.ts';

// The rules of the members panel: roles as select values, the roles offered, and what the browser
// may send.

const EDITORS = '0c000000-0000-4000-8000-000000000001';
const roles = {
  systemRoles: [{ key: 'owner', permissions: [] }],
  items: [
    { id: EDITORS, name: 'editors', permissions: ['demo.items.write'] },
    { id: '0c000000-0000-4000-8000-000000000002', name: 'auditors', permissions: [] },
  ],
};

describe('the members panel', () => {
  it('turns roles into select values and back', () => {
    for (const role of [
      { kind: 'system', key: 'owner' },
      { kind: 'tenant', roleId: EDITORS },
    ] as const) {
      expect(roleFromValue(roleValue(role))).toEqual(role);
    }
    for (const value of ['', 'system:', 'tenant', 'other:x']) {
      expect(roleFromValue(value)).toBeUndefined();
    }
  });

  it('offers the system roles first, then the tenant’s by name', () => {
    expect(roleChoices(roles).map((choice) => choice.label)).toEqual([
      'owner',
      'auditors',
      'editors',
    ]);
  });

  it('names a role by its key or name, and an unknown tenant role by its id', () => {
    expect(roleLabel({ kind: 'system', key: 'owner' }, roles)).toBe('owner');
    expect(roleLabel({ kind: 'tenant', roleId: EDITORS }, roles)).toBe('editors');
    const gone = '0c000000-0000-4000-8000-0000000000ff';
    expect(roleLabel({ kind: 'tenant', roleId: gone }, roles)).toBe(gone);
  });

  it('sends a user id and one role, and nothing else', () => {
    const role = { kind: 'tenant', roleId: EDITORS };
    expect(newMemberSchema.safeParse({ subject: 'b0b-0001', role }).success).toBe(true);
    for (const body of [
      { subject: '', role },
      { subject: 'with space', role },
      { subject: 'x'.repeat(256), role },
      { subject: 'b0b-0001', role: { kind: 'tenant', roleId: 'not-a-uuid' } },
      { subject: 'b0b-0001', role, systemRole: 'owner' },
      // Dot segments: a URL drops them, so such a member could never be removed again.
      { subject: '.', role },
      { subject: '..', role },
    ]) {
      expect(newMemberSchema.safeParse(body).success).toBe(false);
    }
  });

  it('accepts a role change with a role only', () => {
    const role = { kind: 'tenant', roleId: EDITORS };
    expect(memberRoleSchema.safeParse({ role }).success).toBe(true);
    for (const body of [
      {},
      { role, subject: 'b0b-0001' },
      { role: { kind: 'tenant', roleId: 'not-a-uuid' } },
      { role: { kind: 'system', key: 'Not A Key' } },
    ]) {
      expect(memberRoleSchema.safeParse(body).success).toBe(false);
    }
  });
});
