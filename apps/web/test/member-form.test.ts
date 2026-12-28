import { describe, expect, it } from 'vitest';
import { roleChoices, roleFromValue, roleLabel, roleValue } from '../src/lib/member-form.ts';
import { invitationRefusal } from '../src/lib/invitation.ts';
import {
  acceptInvitationSchema,
  memberRoleSchema,
  newInvitationSchema,
} from '../src/lib/tenant-schemas.ts';

// The rules of the members panel and the invitation page: roles as select values, the roles
// offered, what the browser may send, and how a refusal is explained.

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

  it('invites with an address and a language of the app, and nothing else', () => {
    expect(newInvitationSchema.safeParse({ email: 'bob@example.test', locale: 'de' }).success).toBe(
      true,
    );
    for (const body of [
      { email: '', locale: 'en' },
      { email: 'not an address', locale: 'en' },
      { email: `${'x'.repeat(250)}@example.test`, locale: 'en' },
      { email: 'bob@example.test', locale: 'fr' },
      { email: 'bob@example.test' },
      // The role is given after the user joined; the tenant's name comes from the tenancy service.
      { email: 'bob@example.test', locale: 'en', role: { kind: 'system', key: 'owner' } },
      { email: 'bob@example.test', locale: 'en', tenantName: 'Elsewhere' },
    ]) {
      expect(newInvitationSchema.safeParse(body).success).toBe(false);
    }
  });

  it('accepts with a token only', () => {
    expect(acceptInvitationSchema.safeParse({ token: 'fictional-token' }).success).toBe(true);
    for (const body of [
      {},
      { token: '' },
      { token: 'x'.repeat(201) },
      { token: 't', tenant: 'x' },
    ]) {
      expect(acceptInvitationSchema.safeParse(body).success).toBe(false);
    }
  });

  it('explains a refused acceptance by its status', () => {
    expect(invitationRefusal(404)).toBe('invalid');
    expect(invitationRefusal(403)).toBe('otherAddress');
    expect(invitationRefusal(502)).toBe('failed');
    expect(invitationRefusal(undefined)).toBe('failed');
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
