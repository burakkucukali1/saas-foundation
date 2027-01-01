import { describe, expect, it } from 'vitest';
import {
  isOwnerRole,
  memberLabel,
  roleChoices,
  roleFromValue,
  roleLabel,
  roleValue,
} from '../src/lib/member-form.ts';
import { invitationRefusal } from '../src/lib/invitation.ts';
import {
  acceptInvitationSchema,
  memberRoleSchema,
  newInvitationSchema,
} from '../src/lib/tenant-schemas.ts';

import { OWNER, roleOf } from './support/roles.ts';

// The rules of the members panel and the invitation page: roles as select values, the roles
// offered, what the browser may send, and how a refusal is explained.

const EDITORS = '0c000000-0000-4000-8000-000000000001';
const roles = {
  systemRoles: [
    OWNER,
    { ...OWNER, key: 'fictional', names: { en: 'Fictional', de: 'Erfunden', tr: 'Kurgusal' } },
  ],
  items: [
    {
      ...roleOf(EDITORS, 'editors'),
      names: { en: 'Editors', de: 'Redaktion', tr: 'Çizerler' },
    },
    {
      ...roleOf('0c000000-0000-4000-8000-000000000002', 'auditors'),
      names: { en: 'Auditors', de: 'Prüfung', tr: 'Denetçiler' },
    },
  ],
};

describe('what a member is called', () => {
  it('is the name, else the address, else the id', () => {
    const subject = 'fictional-id';
    const email = 'ada@example.test';
    expect(memberLabel({ subject, email, name: 'Ada Example' })).toBe('Ada Example');
    expect(memberLabel({ subject, email })).toBe(email);
    expect(memberLabel({ subject })).toBe(subject);
  });
});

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

  it('knows the owner’s role from a role that only has its name', () => {
    expect(isOwnerRole({ kind: 'system', key: 'owner' })).toBe(true);
    expect(isOwnerRole({ kind: 'system', key: 'fictional' })).toBe(false);
    expect(isOwnerRole({ kind: 'tenant', roleId: 'owner' })).toBe(false);
  });

  it('offers the system roles except the owner’s, then the tenant’s by name, in the language', () => {
    const labels = (locale: string) => roleChoices(roles, locale).map((choice) => choice.label);
    expect(labels('en')).toEqual(['Fictional', 'Auditors', 'Editors']);
    expect(labels('de')).toEqual(['Erfunden', 'Prüfung', 'Redaktion']);
    // As the Turkish alphabet has them: Ç before D.
    expect(labels('tr')).toEqual(['Kurgusal', 'Çizerler', 'Denetçiler']);
  });

  it('names a role in the language, and an unknown one by its key or id', () => {
    expect(roleLabel({ kind: 'system', key: 'owner' }, roles, 'tr')).toBe('Sahip');
    expect(roleLabel({ kind: 'tenant', roleId: EDITORS }, roles, 'de')).toBe('Redaktion');
    expect(roleLabel({ kind: 'system', key: 'owner' }, undefined, 'de')).toBe('owner');
    const gone = '0c000000-0000-4000-8000-0000000000ff';
    expect(roleLabel({ kind: 'tenant', roleId: gone }, roles, 'en')).toBe(gone);
    // The roles could not be read.
    expect(roleLabel({ kind: 'tenant', roleId: EDITORS }, undefined, 'en')).toBe(EDITORS);
  });

  it('invites with an address, a language of the app and maybe a role, and nothing else', () => {
    expect(newInvitationSchema.safeParse({ email: 'bob@example.test', locale: 'de' }).success).toBe(
      true,
    );
    const role = { kind: 'system', key: 'owner' };
    expect(
      newInvitationSchema.safeParse({ email: 'bob@example.test', locale: 'en', role }).success,
    ).toBe(true);
    for (const body of [
      { email: '', locale: 'en' },
      { email: 'not an address', locale: 'en' },
      { email: `${'x'.repeat(250)}@example.test`, locale: 'en' },
      { email: 'bob@example.test', locale: 'fr' },
      { email: 'bob@example.test' },
      { email: 'bob@example.test', locale: 'en', role: 'owner' },
      { email: 'bob@example.test', locale: 'en', role: { kind: 'tenant', roleId: 'readers' } },
      // The tenant's name comes from the tenancy service.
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
