import { describe, expect, it } from 'vitest';
import { newTenantRefusal } from '../src/lib/new-tenant.ts';
import { newTenantSchema } from '../src/lib/tenant-schemas.ts';

// The home page's form for a tenant of one's own (docs/adr/0039): what the browser may send, and how
// a refusal is explained. The tenancy service checks everything again.

describe('a new tenant', () => {
  const request = { slug: 'lantern-studio', name: 'Lantern Studio', locale: 'en' };

  it('is sent with a slug, a name and the language of the welcome email', () => {
    expect(newTenantSchema.safeParse(request).success).toBe(true);
  });

  it.each([
    ['a slug that is no slug', { ...request, slug: 'Lantern Studio' }],
    ['a blank name', { ...request, name: '  ' }],
    ['a name with a line break', { ...request, name: 'Lantern\nStudio' }],
    ['a name too long', { ...request, name: 'x'.repeat(201) }],
    ['a language the emails lack', { ...request, locale: 'fr' }],
    ['an owner chosen by the browser', { ...request, owner: 'someone-else' }],
  ])('is never sent with %s', (_case, body) => {
    expect(newTenantSchema.safeParse(body).success).toBe(false);
  });

  it.each([
    [403, 'unverified'],
    [409, 'conflict'],
    [422, 'invalid'],
    [502, 'failed'],
    [undefined, 'failed'],
  ] as const)('explains %s as %s', (status, message) => {
    expect(newTenantRefusal(status)).toBe(message);
  });
});
