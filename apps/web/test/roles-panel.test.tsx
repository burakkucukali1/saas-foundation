import { readFileSync } from 'node:fs';
import path from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import { messageKeys } from '@workspace/web-core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RolesPanel } from '../src/app/(app)/t/[tenantSlug]/roles-panel.tsx';
import { rolesQueryKey, type Roles } from '../src/lib/tenant-schemas.ts';

// The roles panel's first render, from roles already in the query cache (as the server's prefetch
// leaves them), with the real English messages. Its requests go through the BFF routes, covered
// end to end in e2e/tenants.spec.ts.

function isMessages(value: unknown): value is AbstractIntlMessages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const parsed: unknown = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '..', 'messages', 'en.json'), 'utf8'),
);
if (!isMessages(parsed)) throw new Error('messages/en.json is not an object');
const messages = parsed;

function render(roles?: Roles): string {
  const queryClient = new QueryClient();
  if (roles !== undefined) queryClient.setQueryData(rolesQueryKey('north'), roles);
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <QueryClientProvider client={queryClient}>
        <RolesPanel tenantSlug="north" />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

// Fictional: the system role holds less than the catalog offers.
const roles: Roles = {
  systemRoles: [{ key: 'owner', permissions: ['demo.items.read'] }],
  items: [
    {
      id: '0c000000-0000-4000-8000-000000000001',
      name: 'editors',
      permissions: ['demo.items.read'],
    },
  ],
  permissions: ['demo.items.read', 'demo.items.write'],
};

describe('the roles panel', () => {
  it('offers every permission of the catalog as a checkbox, not only those of the system roles', () => {
    const html = render(roles);
    for (const permission of roles.permissions) {
      expect(html).toMatch(
        new RegExp(`<input type="checkbox"[^>]*name="permissions" value="${permission}"`),
      );
    }
    expect(html).not.toContain('<select');
  });

  it('offers editing and deleting for the tenant’s roles only, never for a system role', () => {
    const html = render(roles);
    expect(html).toContain('aria-label="Edit role editors"');
    expect(html).toContain('aria-label="Delete role editors"');
    expect(html).not.toContain('Edit role owner');
    expect(html).not.toContain('Delete role owner');
  });

  it('shows a role as the members list does: a system role stands out (docs/adr/0054)', () => {
    const html = render(roles);
    expect(html).toMatch(/data-slot="badge" data-variant="default"[^>]*>owner</);
    expect(html).toMatch(/data-slot="badge" data-variant="secondary"[^>]*>editors</);
  });

  it('says that it loads until there is something to show', () => {
    expect(render()).toMatch(/role="status"[^>]*>Loading roles…/);
  });

  it('cannot create a role before a name and a permission are chosen', () => {
    expect(render(roles)).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*>Create role/);
  });

  it('has every message a result can show', () => {
    const keys = messageKeys(messages);
    for (const key of [
      ...['created', 'denied', 'failed'].map((each) => `create.${each}`),
      ...['saved', 'denied', 'failed', 'save', 'cancel'].map((each) => `edit.${each}`),
      ...['done', 'denied', 'conflict', 'failed'].map((each) => `delete.${each}`),
      ...['title', 'description', 'submit', 'cancel'].map((each) => `delete.confirm.${each}`),
    ]) {
      expect(keys).toContain(`tenant.roles.${key}`);
    }
  });
});
