import { readFileSync } from 'node:fs';
import path from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import { PERMISSION_KEYS } from '@workspace/contracts';
import { messageKeys } from '@workspace/web-core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Can, PermissionsProvider } from '../src/app/_shell/permissions.tsx';
import { NewRoleCard } from '../src/app/(app)/t/[tenantSlug]/(team)/roles/new-role-card.tsx';
import { RolesCard } from '../src/app/(app)/t/[tenantSlug]/(team)/roles/roles-card.tsx';
import type { Locale } from '../src/i18n/locales.ts';
import { rolesQueryKey, type Roles } from '../src/lib/tenant-schemas.ts';
import { OWNER, roleOf } from './support/roles.ts';

// The first render of the roles page's cards, from roles already in the query cache (as the server's prefetch
// leaves them), with the real English messages. Its requests go through the BFF routes, covered
// end to end in e2e/tenants.spec.ts.

function isMessages(value: unknown): value is AbstractIntlMessages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messagesOf(locale: Locale): AbstractIntlMessages {
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(import.meta.dirname, '..', 'messages', `${locale}.json`), 'utf8'),
  );
  if (!isMessages(parsed)) throw new Error(`messages/${locale}.json is not an object`);
  return parsed;
}
const messages = messagesOf('en');

function render(
  roles?: Roles,
  held: readonly string[] = ['access.roles.manage'],
  locale: Locale = 'en',
): string {
  const queryClient = new QueryClient();
  if (roles !== undefined) queryClient.setQueryData(rolesQueryKey('north'), roles);
  return renderCards(queryClient, held, locale);
}

/** The cards as the page has them; that the page does: team-pages.test.tsx. */
function renderCards(
  queryClient: QueryClient,
  held: readonly string[],
  locale: Locale = 'en',
): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} timeZone="UTC" messages={messagesOf(locale)}>
      <QueryClientProvider client={queryClient}>
        <PermissionsProvider held={held}>
          <RolesCard tenantSlug="north" />
          <Can all={['access.roles.manage']}>
            <NewRoleCard tenantSlug="north" />
          </Can>
        </PermissionsProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

// Fictional: the system role holds less than the catalog offers.
const roles: Roles = {
  systemRoles: [OWNER],
  items: [
    {
      ...roleOf('0c000000-0000-4000-8000-000000000001', 'editors', ['audit.records.read']),
      names: { en: 'Editors', de: 'Redaktion', tr: 'Editörler' },
    },
  ],
  permissions: [...PERMISSION_KEYS],
};

describe('the roles page', () => {
  it('shows who may not manage roles what each one allows, and nothing to change it with', () => {
    const html = render(roles, ['access.roles.read']);
    expect(html).toMatch(
      /<ul[^>]*aria-label="What the role Editors allows"[^>]*><li>See activity<span[^>]*> – See what was changed in the workspace, and when\.</,
    );
    for (const control of ['<form', '<button', '<input', 'New role', 'Edit role', 'Delete role']) {
      expect(html, control).not.toContain(control);
    }
  });

  it('offers every permission of the catalog as a checkbox, not only those of the system roles', () => {
    const html = render(roles);
    for (const permission of roles.permissions) {
      expect(html).toMatch(
        new RegExp(`<input type="checkbox"[^>]*name="permissions" value="${permission}"`),
      );
    }
    expect(html).not.toContain('<select');
  });

  it('has a line between the areas of permissions, which screen readers skip', () => {
    const html = render(roles);
    const form = html.slice(html.indexOf('<form'));
    const areas = form.match(/<fieldset class="min-w-0">/g)?.length ?? 0;
    expect(areas).toBeGreaterThan(2);
    const lines = form.match(/<\/fieldset><div[^>]*data-slot="separator"[^>]*><\/div><fieldset/g);
    expect(lines).toHaveLength(areas - 1);
    expect(form.match(/data-slot="separator"/g)).toHaveLength(areas - 1);
    for (const line of lines ?? []) expect(line).toContain('role="none"');
  });

  it.each([
    ['en', 'Members', 'Manage roles', 'Create, change and delete the roles', 'Editors'],
    ['de', 'Mitglieder', 'Rollen verwalten', 'Rollen des Arbeitsbereichs anlegen', 'Redaktion'],
    ['tr', 'Üyeler', 'Rolleri yönetme', 'Çalışma alanının rollerini oluşturur', 'Editörler'],
  ] as const)(
    'speaks %s: names, areas and permissions, and never a code to read',
    (locale, area, label, description, role) => {
      const html = render(roles, ['access.roles.manage'], locale);
      expect(html).toMatch(new RegExp(`<legend[^>]*>${area}</legend>`));
      expect(html).toMatch(new RegExp(`<label[^>]*>${label}</label>`));
      expect(html).toContain(description);
      expect(html).toMatch(new RegExp(`data-variant="secondary"[^>]*>${role}<`));
      for (const page of [html, render(roles, [], locale)]) {
        const read = page.replaceAll(/<[^>]*>/g, ' ');
        expect(PERMISSION_KEYS.filter((code) => read.includes(code))).toEqual([]);
      }
    },
  );

  it('calls a permission it has no words for another one, not by its code', () => {
    const html = render({ ...roles, permissions: ['future.things.read'] });
    expect(html).toMatch(/<legend[^>]*>More<\/legend>/);
    expect(html).toMatch(/<label[^>]*>Another permission<\/label>/);
    expect(html.replaceAll(/<[^>]*>/g, ' ')).not.toContain('future.things.read');
  });

  it('asks for the name in every language, and marks the tabs that have none', () => {
    const html = render(roles);
    const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>.*?<\/button>/gs)].map((match) =>
      match[0]
        .replaceAll(/<[^>]*>/g, ' ')
        .replaceAll(/\s+/g, ' ')
        .trim(),
    );
    expect(tabs).toEqual(['English', 'Deutsch', 'Türkçe'].map((each) => `${each} needs a name`));
    // The default language is the one the others are copied from.
    expect(html).not.toContain('Use the same as');
    // What is wrong is said after a submit, not before.
    expect(html).not.toContain('role="alert"');
  });

  it('offers editing and deleting for the tenant’s roles only, never for a system role', () => {
    const html = render(roles);
    expect(html).toContain('aria-label="Edit role Editors"');
    expect(html).toContain('aria-label="Delete role Editors"');
    expect(html).not.toContain('Edit role Owner');
    expect(html).not.toContain('Delete role Owner');
  });

  it('shows a role as the members list does: a system role stands out (docs/adr/0054)', () => {
    const html = render(roles);
    expect(html).toMatch(/data-slot="badge" data-variant="default"[^>]*>Owner</);
    expect(html).toMatch(/data-slot="badge" data-variant="secondary"[^>]*>Editors</);
  });

  it('says when there is no role yet, and when the roles could not be loaded', () => {
    expect(render({ ...roles, items: [] })).not.toContain('tenant-roles');
    expect(render({ ...roles, items: [] })).toContain(
      'This workspace has no roles of its own yet.',
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
    queryClient
      .getQueryCache()
      .build(queryClient, { queryKey: rolesQueryKey('north') })
      .setState({ status: 'error', error: new Error('fictional'), fetchStatus: 'idle' });
    const html = renderCards(queryClient, ['access.roles.manage']);
    expect(html).toMatch(/role="alert"[^>]*>.*?could not be loaded/s);
    expect(html).not.toContain('<form');
  });

  it('says that it loads until there is something to show', () => {
    expect(render()).toMatch(/role="status"[^>]*>Loading roles…/);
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
