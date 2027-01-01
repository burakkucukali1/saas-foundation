import { readFileSync } from 'node:fs';
import path from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import { TooltipProvider } from '@workspace/ui';
import { messageKeys } from '@workspace/web-core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Locale } from '../src/i18n/locales.ts';
import { PermissionsProvider } from '../src/app/_shell/permissions.tsx';
import { MembersPanel } from '../src/app/(app)/t/[tenantSlug]/settings/members/members-panel.tsx';
import {
  invitationsQueryKey,
  membersQueryKey,
  rolesQueryKey,
  type Invitations,
  type Members,
  type Roles,
} from '../src/lib/tenant-schemas.ts';
import { OWNER, roleOf } from './support/roles.ts';

// The members panel's first render, from members and roles already in the query cache (as the
// server's prefetch leaves them), with the real English messages. Its requests go through the BFF
// routes, covered end to end in e2e/members.spec.ts.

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

const ALICE = 'a11ce000-0000-4000-8000-000000000001';
const BOB = 'b0b00000-0000-4000-8000-000000000002';
const READERS = '0c000000-0000-4000-8000-000000000001';
const CAROL = 'ca201000-0000-4000-8000-000000000003';

const roles: Roles = {
  systemRoles: [OWNER],
  items: [{ ...roleOf(READERS, 'readers'), names: { en: 'Readers', de: 'Leser', tr: 'Okurlar' } }],
  permissions: ['demo.items.read'],
};

const members: Members = {
  items: [
    {
      subject: ALICE,
      since: '2026-12-01T10:00:00.000Z',
      name: 'Alice Example',
      email: 'alice@example.test',
      roles: [{ kind: 'system', key: 'owner' }],
    },
    {
      subject: BOB,
      since: '2026-12-27T10:00:00.000Z',
      email: 'bob@example.test',
      roles: [{ kind: 'tenant', roleId: READERS }],
    },
    { subject: CAROL, since: '2026-12-27T11:00:00.000Z', roles: [] },
  ],
};

const invitations: Invitations = {
  items: [
    {
      id: 'e0000000-0000-4000-8000-000000000001',
      email: 'dave@example.test',
      createdAt: '2026-12-27T10:00:00.000Z',
      expiresAt: '2027-01-03T10:00:00.000Z',
      role: { kind: 'tenant', roleId: READERS },
    },
    {
      id: 'e0000000-0000-4000-8000-000000000002',
      email: 'erin@example.test',
      createdAt: '2026-12-27T10:00:00.000Z',
      expiresAt: '2027-01-03T10:00:00.000Z',
    },
  ],
};

function render(
  open: Invitations | undefined = invitations,
  listed?: Members | 'none',
  locale: Locale = 'en',
): string {
  const queryClient = new QueryClient();
  if (listed !== 'none') queryClient.setQueryData(membersQueryKey('north'), listed ?? members);
  if (listed !== 'none') queryClient.setQueryData(invitationsQueryKey('north'), open);
  queryClient.setQueryData(rolesQueryKey('north'), roles);
  return renderPanel(queryClient, locale);
}

const MANAGER = ['access.assignments.manage', 'tenancy.members.manage'];

function renderPanel(
  queryClient: QueryClient,
  locale: Locale,
  held: readonly string[] = MANAGER,
  you = ALICE,
): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      timeZone="UTC"
      messages={messagesOf(locale)}
      onError={(error) => {
        throw error;
      }}
    >
      <QueryClientProvider client={queryClient}>
        <PermissionsProvider held={held}>
          <TooltipProvider>
            <MembersPanel tenantSlug="north" you={you} />
          </TooltipProvider>
        </PermissionsProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

/** The part of the page that shows one member. */
function rowOf(html: string, subject: string): string {
  const row = new RegExp(`<li[^>]*data-subject="${subject}".*?</li>`, 's').exec(html)?.[0];
  if (row === undefined) throw new Error(`no row for ${subject}`);
  return row;
}

describe('the members panel', () => {
  it('counts the members, also a single one', () => {
    expect(render()).toMatch(/data-testid="member-count"[^>]*>3 members</);
    const alone = { items: members.items.slice(0, 1) };
    expect(render(invitations, alone)).toMatch(/data-testid="member-count"[^>]*>1 member</);
  });

  it('shows who each member is, with initials, and since when they belong to the tenant', () => {
    const html = render();
    const alice = rowOf(html, ALICE);
    expect(alice).toContain('Alice Example');
    expect(alice).toContain('alice@example.test');
    expect(alice).toMatch(/data-slot="avatar"[^>]*aria-hidden="true"/);
    expect(alice).toContain('>AE<');
    expect(alice).toContain('Joined Dec 1, 2026');
    // Without a name the address stands alone, and without either the id does.
    expect(alice).toMatch(/text-muted-foreground">alice@example\.test</);
    expect(rowOf(html, BOB)).toMatch(/font-medium[^>]*>bob@example\.test</);
    expect(rowOf(html, BOB)).not.toMatch(/text-muted-foreground">bob@/);
    expect(rowOf(html, CAROL)).toContain(`>${CAROL}<`);
  });

  it('says that it loads until there is something to show', () => {
    const html = render(undefined, 'none');
    expect(html).toMatch(/role="status"[^>]*>Loading members…/);
    expect(html).toMatch(/role="status"[^>]*>Loading invitations…/);
    expect(html).not.toContain('member-count');
  });

  it('says which list could not be loaded, and does not call it empty', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
    for (const queryKey of [membersQueryKey('north'), invitationsQueryKey('north')]) {
      queryClient
        .getQueryCache()
        .build(queryClient, { queryKey })
        .setState({ status: 'error', error: new Error('fictional'), fetchStatus: 'idle' });
    }
    const html = renderPanel(queryClient, 'en');
    expect(html).toMatch(/role="alert"[^>]*>.*?The members could not be loaded\./s);
    expect(html).toMatch(/role="alert"[^>]*>.*?The invitations could not be loaded\./s);
    expect(html).not.toContain('No invitations sent');
    expect(html).not.toContain('member-count');
  });

  it('speaks German', () => {
    const html = render(invitations, undefined, 'de');
    expect(html).toMatch(/data-testid="member-count"[^>]*>3 Mitglieder</);
    expect(rowOf(html, ALICE)).toContain('Beigetreten am 1. Dez. 2026');
    expect(rowOf(html, ALICE)).toContain('(Sie)');
    expect(rowOf(html, ALICE)).toContain('>Inhaber<');
    expect(rowOf(html, BOB)).toContain('>Leser<');
    expect(rowOf(html, BOB)).toContain('aria-label="Rolle ändern für bob@example.test"');
    expect(rowOf(html, BOB)).toContain('aria-label="Entfernen: Mitglied bob@example.test"');
    expect(html).toContain('Gültig bis 3. Jan. 2027');
    expect(render({ items: [] }, undefined, 'de')).toContain('Keine Einladungen gesendet');
  });

  it('speaks Turkish, with its dates and its plural', () => {
    const html = render(invitations, undefined, 'tr');
    expect(html).toMatch(/data-testid="member-count"[^>]*>3 üye</);
    expect(rowOf(html, ALICE)).toContain('Katılma tarihi: 1 Ara 2026');
    expect(rowOf(html, ALICE)).toContain('(siz)');
    expect(rowOf(html, ALICE)).toContain('>Sahip<');
    expect(rowOf(html, BOB)).toContain('>Okurlar<');
    expect(rowOf(html, BOB)).toContain('aria-label="Rolü değiştir: bob@example.test"');
    expect(rowOf(html, BOB)).toContain('aria-label="Çıkar: bob@example.test"');
    expect(html).toContain('Son geçerlilik: 3 Oca 2027');
    expect(render({ items: [] }, undefined, 'tr')).toContain('Gönderilmiş davet yok');
  });

  it('shows every role of a member who holds several', () => {
    const both: Members = {
      items: [
        {
          subject: BOB,
          since: '2026-12-27T10:00:00.000Z',
          roles: [
            { kind: 'tenant', roleId: READERS },
            { kind: 'system', key: 'owner' },
          ],
        },
      ],
    };
    const row = rowOf(render(invitations, both), BOB);
    expect(row).toMatch(/data-slot="badge" data-variant="default"[^>]*>Owner</);
    expect(row).toMatch(/data-slot="badge" data-variant="secondary"[^>]*>Readers</);
    // One of them is the owner's: nothing to change or to remove.
    expect(row).not.toContain('<button');
  });

  it('lists every member with the role it holds, and marks the viewer', () => {
    const html = render();
    expect(rowOf(html, BOB)).toMatch(/data-slot="badge" data-variant="secondary"[^>]*>Readers</);
    expect(rowOf(html, ALICE)).toMatch(/data-slot="badge" data-variant="default"[^>]*>Owner</);
    expect(html.match(/data-testid="tenant-member"/g)).toHaveLength(3);
    expect(html.match(/\(you\)/g)).toHaveLength(1);
    expect(rowOf(html, ALICE)).toContain('(you)');
    // A member without a role says so.
    expect(rowOf(html, CAROL)).toMatch(/data-variant="outline"[^>]*>no role</);
  });

  it('offers changing the role and removing as icons, named for screen readers', () => {
    const row = rowOf(render(), BOB);
    const buttons = [...row.matchAll(/<button[^>]*>.*?<\/button>/gs)].map((match) => match[0]);
    expect(buttons.map((button) => /aria-label="([^"]*)"/.exec(button)?.[1])).toEqual([
      'Change role of bob@example.test',
      'Remove member bob@example.test',
    ]);
    for (const button of buttons) {
      expect(button).toMatch(/<svg[^>]*aria-hidden="true"/);
      // No text on it: the tooltip says what it does (e2e/members.spec.ts).
      expect(button.replaceAll(/<[^>]*>/g, '')).toBe('');
    }
  });

  it('offers neither for the owner, whose role stays', () => {
    const html = render();
    expect(rowOf(html, ALICE)).not.toContain('<button');
    expect(rowOf(html, CAROL)).toContain('<button');
    // Nor to another manager.
    const queryClient = new QueryClient();
    queryClient.setQueryData(membersQueryKey('north'), members);
    const seenByBob = renderPanel(queryClient, 'en', MANAGER, BOB);
    expect(rowOf(seenByBob, ALICE)).not.toContain('<button');
    expect(rowOf(seenByBob, BOB)).toContain('<button');
  });

  it.each([
    // What is held, and whether each is there: invitations and inviting, changing a role, removing.
    [[], false, false, false],
    [['access.assignments.manage'], false, true, false],
    [['tenancy.members.manage'], true, false, false],
    [MANAGER, true, true, true],
  ])('shows who holds %o only the controls that allows', (held, invites, changes, removes) => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(membersQueryKey('north'), members);
    queryClient.setQueryData(rolesQueryKey('north'), roles);
    const html = renderPanel(queryClient, 'en', held);
    expect(html).toContain('Alice Example');
    expect(html.includes('id="invitations"')).toBe(invites);
    expect(html.includes('Invite member')).toBe(invites);
    expect(html.includes('Change role of')).toBe(changes);
    expect(html.includes('Remove member')).toBe(removes);
  });

  it('offers to send an invitation with a role again only to who may give roles', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(membersQueryKey('north'), members);
    queryClient.setQueryData(invitationsQueryKey('north'), invitations);
    queryClient.setQueryData(rolesQueryKey('north'), roles);
    const html = renderPanel(queryClient, 'en', ['tenancy.members.manage']);
    expect(html).not.toContain('Send again: invitation to dave@example.test');
    expect(html).toContain('Send again: invitation to erin@example.test');
    expect(html).toContain('Withdraw the invitation to dave@example.test');
  });

  it('invites from a button that opens a dialog (its form: e2e/members.spec.ts)', () => {
    const html = render();
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>.*?Invite member<\/button>/s);
    expect(html).not.toContain('type="email"');
  });

  it('lists the open invitations with their expiry, each with a way to send it again and to withdraw it', () => {
    const html = render();
    expect(html.match(/data-testid="tenant-invitation"/g)).toHaveLength(2);
    // The role each one offers, or that it offers none.
    expect(html).toMatch(
      /dave@example\.test.*?data-slot="badge" data-variant="secondary"[^>]*>Readers<.*?erin@example\.test/s,
    );
    expect(html).toMatch(
      /erin@example\.test.*?data-slot="badge" data-variant="outline"[^>]*>no role</s,
    );
    expect(html).toContain('dave@example.test');
    expect(html).toContain('Valid until Jan 3, 2027');
    expect(html).toContain('aria-label="Withdraw the invitation to dave@example.test"');
    expect(html).toContain('aria-label="Send again: invitation to dave@example.test"');
    const empty = render({ items: [] });
    expect(empty).toMatch(/data-slot="empty-media".*?lucide-mail/s);
    expect(empty).toContain('No invitations sent');
  });

  it('has every message the invitation page can show', () => {
    const keys = messageKeys(messages);
    for (const key of [
      'missing',
      'invalid',
      'otherAddress',
      'failed',
      'accepted',
      'submit',
      'title',
    ]) {
      expect(keys).toContain(`invitation.${key}`);
    }
  });

  it('has every message a result can show', () => {
    const keys = messageKeys(messages);
    for (const key of [
      'invite.sent',
      'invite.denied',
      'invite.planLimit',
      'invite.failed',
      ...['done', 'denied', 'failed'].map((each) => `invitations.resend.${each}`),
      'invitations.withdraw.done',
      'invitations.withdraw.denied',
      'invitations.withdraw.failed',
      ...['change', 'remove'].flatMap((action) =>
        ['done', 'denied', 'failed'].map((each) => `${action}.${each}`),
      ),
    ]) {
      expect(keys).toContain(`tenant.members.${key}`);
    }
  });
});
