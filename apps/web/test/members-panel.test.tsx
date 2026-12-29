import { readFileSync } from 'node:fs';
import path from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import { messageKeys } from '@workspace/web-core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MembersPanel } from '../src/app/(app)/t/[tenantSlug]/members-panel.tsx';
import {
  invitationsQueryKey,
  membersQueryKey,
  rolesQueryKey,
  type Invitations,
  type Members,
  type Roles,
} from '../src/lib/tenant-schemas.ts';

// The members panel's first render, from members and roles already in the query cache (as the
// server's prefetch leaves them), with the real English messages. Its requests go through the BFF
// routes, covered end to end in e2e/members.spec.ts.

function isMessages(value: unknown): value is AbstractIntlMessages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const parsed: unknown = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '..', 'messages', 'en.json'), 'utf8'),
);
if (!isMessages(parsed)) throw new Error('messages/en.json is not an object');
const messages = parsed;

const ALICE = 'a11ce000-0000-4000-8000-000000000001';
const BOB = 'b0b00000-0000-4000-8000-000000000002';
const READERS = '0c000000-0000-4000-8000-000000000001';
const CAROL = 'ca201000-0000-4000-8000-000000000003';

const roles: Roles = {
  systemRoles: [{ key: 'owner', permissions: ['demo.items.read'] }],
  items: [{ id: READERS, name: 'readers', permissions: ['demo.items.read'] }],
  permissions: ['demo.items.read'],
};

const members: Members = {
  items: [
    {
      subject: ALICE,
      since: '2026-12-01T10:00:00.000Z',
      roles: [{ kind: 'system', key: 'owner' }],
    },
    {
      subject: BOB,
      since: '2026-12-27T10:00:00.000Z',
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
    },
  ],
};

function render(open: Invitations = invitations): string {
  const queryClient = new QueryClient();
  queryClient.setQueryData(membersQueryKey('north'), members);
  queryClient.setQueryData(invitationsQueryKey('north'), open);
  queryClient.setQueryData(rolesQueryKey('north'), roles);
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={messages}
      onError={(error) => {
        throw error;
      }}
    >
      <QueryClientProvider client={queryClient}>
        <MembersPanel tenantSlug="north" you={ALICE} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

describe('the members panel', () => {
  it('lists every member with the role it holds, and marks the viewer', () => {
    const html = render();
    expect(html).toContain(`<code class="text-sm">${ALICE}</code>`);
    expect(html).toContain(`<code class="text-sm">${BOB}</code>`);
    expect(html).toContain('readers');
    expect(html.match(/data-testid="tenant-member"/g)).toHaveLength(3);
    expect(html).toContain('>you<');
    // A member without a role says so, and offers a choice instead of a role.
    expect(html).toContain('no role');
    expect(html).toContain('Choose a role');
  });

  it('offers changing the role and removing for each member, named for screen readers', () => {
    const html = render();
    expect(html).toContain(`aria-label="Remove member ${BOB}"`);
    expect(html).toContain(`aria-label="Change role of ${BOB}"`);
  });

  it('offers the system roles and the tenant’s roles to give a member', () => {
    const html = render();
    expect(html).toContain('value="system:owner"');
    expect(html).toContain(`value="tenant:${READERS}"`);
  });

  it('invites by email, with nothing to send until an address is typed', () => {
    const html = render();
    expect(html).toContain('Invite a member');
    expect(html).toMatch(/<input[^>]*type="email"[^>]*name="email"/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*>Send invitation/);
    // No user id and no role: the invited user joins without one, and a member gives it here.
    expect(html).not.toContain('name="subject"');
  });

  it('lists the open invitations with their expiry, each with a way to withdraw it', () => {
    const html = render();
    expect(html.match(/data-testid="tenant-invitation"/g)).toHaveLength(1);
    expect(html).toContain('dave@example.test');
    expect(html).toContain('until Jan 3, 2027');
    expect(html).toContain('aria-label="Withdraw the invitation to dave@example.test"');
    expect(render({ items: [] })).toContain('No open invitations.');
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
