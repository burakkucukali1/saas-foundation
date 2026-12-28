import { describe, expect, it } from 'vitest';
import {
  EMAIL_TENANT_NAME_MAX,
  emailTenantName,
  formatInvitationToken,
  normalizeEmail,
  parseInvitationToken,
} from '../src/domain/invitation.ts';
import { invitationSecrets } from '../src/infrastructure/invitation-secrets.ts';
import { ATLAS } from './support/fixtures.ts';

// An invitation's token and address (docs/adr/0035).

describe("an invitation's token", () => {
  it('names the tenant and carries the secret, and reads back', () => {
    const secret = invitationSecrets.create();
    const token = formatInvitationToken({ tenantId: ATLAS.id, secret });
    expect(parseInvitationToken(token)).toEqual({ tenantId: ATLAS.id, secret });
  });

  it.each([
    ['empty', ''],
    ['without a tenant', `.${'x'.repeat(43)}`],
    ['with a short secret', `${ATLAS.id}.${'x'.repeat(42)}`],
    ['with a long secret', `${ATLAS.id}.${'x'.repeat(44)}`],
    ['with an uppercase tenant', `${ATLAS.id.toUpperCase()}.${'x'.repeat(43)}`],
    ['with a character outside base64url', `${ATLAS.id}.${'x'.repeat(42)}+`],
    ['with something after it', `${ATLAS.id}.${'x'.repeat(43)}\n`],
  ])('is none when %s', (_case, token) => {
    expect(parseInvitationToken(token)).toBeUndefined();
  });

  it('has a fresh 256-bit secret each time, stored only as its 32-byte hash', () => {
    const secrets = new Set(Array.from({ length: 50 }, () => invitationSecrets.create()));
    expect(secrets.size).toBe(50);
    for (const secret of secrets) expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [first = ''] = secrets;
    expect(invitationSecrets.hash(first)).toHaveLength(32);
    // SHA-256, by its published test vector.
    expect(Buffer.from(invitationSecrets.hash('abc')).toString('hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe("an invitation's address", () => {
  it('is compared in lowercase, without surrounding spaces', () => {
    expect(normalizeEmail('  Bob@Example.TEST ')).toBe('bob@example.test');
  });
});

describe("the tenant's name in an invitation email", () => {
  it('drops control and invisible format characters, which a tenant name may hold', () => {
    expect(emailTenantName('Atlas\u0007\tWorks\u202e\u200b')).toBe('Atlas Works');
    expect(emailTenantName('\u0007\u202e')).toBe('-');
  });

  it('keeps at most what the notification service accepts, never half a character', () => {
    expect(emailTenantName('x'.repeat(250))).toHaveLength(EMAIL_TENANT_NAME_MAX);
    const astral = emailTenantName(`${'x'.repeat(199)}😀`);
    expect(astral).toBe('x'.repeat(199));
  });
});
