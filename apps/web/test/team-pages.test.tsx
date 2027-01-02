import { readFileSync } from 'node:fs';
import path from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createFormatter,
  createTranslator,
  NextIntlClientProvider,
  type AbstractIntlMessages,
} from 'next-intl';
import { TooltipProvider } from '@workspace/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditRecords, Members, Roles } from '../src/lib/tenant-schemas.ts';
import { OWNER, roleOf } from './support/roles.ts';

// The members, roles and activity pages of a tenant (docs/adr/0058, 0062), as the server sends them: what the layout learns about the viewer decides what each page offers.

function isMessages(value: unknown): value is AbstractIntlMessages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const parsed: unknown = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '..', 'messages', 'en.json'), 'utf8'),
);
if (!isMessages(parsed)) throw new Error('messages/en.json is not an object');
const messages = parsed;

const TENANT = { id: '0a0a0a0a-0000-4000-8000-00000000000a', slug: 'north', name: 'North' };
const ALICE = 'a11ce000-0000-4000-8000-000000000001';
const state = vi.hoisted(
  (): {
    held: string[] | Error;
    members?: unknown;
    roles?: unknown;
    activity: unknown;
    names?: Error;
    reported: string[];
  } => ({
    held: [],
    activity: 'hidden',
    reported: [],
  }),
);
const viewer = vi.hoisted(() => ({ signedIn: true, member: true }));

const members: Members = {
  items: [
    {
      subject: ALICE,
      since: '2026-12-01T10:00:00.000Z',
      name: 'Alice Example',
      roles: [{ kind: 'system', key: 'owner' }],
    },
  ],
};
const roles: Roles = {
  systemRoles: [OWNER],
  items: [roleOf('0c000000-0000-4000-8000-000000000001', 'editors')],
  permissions: ['demo.items.read'],
};

vi.mock('next-intl/server', () => ({
  getLocale: () => Promise.resolve('en'),
  getTranslations: (namespace: string) =>
    Promise.resolve(createTranslator({ locale: 'en', messages, namespace, timeZone: 'UTC' })),
  getFormatter: () => Promise.resolve(createFormatter({ locale: 'en', timeZone: 'UTC' })),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/t/north/members',
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('../src/server/session.ts', () => ({
  currentUser: () =>
    Promise.resolve(viewer.signedIn ? { subject: ALICE, username: 'alice' } : undefined),
}));
const given = (value: unknown): Promise<unknown> =>
  value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
vi.mock('../src/server/tenant-data.ts', () => ({
  tenantBySlug: () => Promise.resolve(viewer.member ? TENANT : undefined),
  permissionsOf: () =>
    given(state.held instanceof Error ? state.held : new Set<string>(state.held)),
  membersOf: () => given(state.members ?? members),
  rolesOf: () => given(state.roles ?? roles),
  recentActivityOf: () => given(state.activity),
  memberNamesOf: () => given(state.names ?? new Map([[ALICE, 'Alice Example']])),
  reportFailure: (message: string) => {
    state.reported.push(message);
    return Promise.resolve();
  },
}));

const { default: Layout } = await import('../src/app/(app)/t/[tenantSlug]/(team)/layout.tsx');
const { default: MembersPage } =
  await import('../src/app/(app)/t/[tenantSlug]/(team)/members/page.tsx');
const { default: RolesPage } =
  await import('../src/app/(app)/t/[tenantSlug]/(team)/roles/page.tsx');
const { default: ActivityPage } =
  await import('../src/app/(app)/t/[tenantSlug]/(team)/activity/page.tsx');

const north = { params: Promise.resolve({ tenantSlug: 'north' }) };

/** The page inside its layout, as the server renders it. */
async function html(page: Promise<React.ReactNode>): Promise<string> {
  const { renderToReadableStream } = await import('react-dom/server');
  const stream = await renderToReadableStream(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>{await Layout({ ...north, children: await page })}</TooltipProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll('<!-- -->', '');
}

afterEach(() => {
  state.held = [];
  delete state.members;
  delete state.roles;
  state.activity = 'hidden';
  delete state.names;
  state.reported = [];
  Object.assign(viewer, { signedIn: true, member: true });
});

describe('the members page', () => {
  it('shows a reader the members only', async () => {
    const page = await html(MembersPage(north));
    expect(page).toContain('Alice Example');
    expect(page).not.toContain('id="invitations"');
    expect(page).not.toContain('Invite member');
  });

  it('shows who manages members the invitations too', async () => {
    state.held = ['tenancy.members.manage'];
    const page = await html(MembersPage(north));
    expect(page).toContain('id="invitations"');
    expect(page).toContain('Invite member');
  });

  it('offers nothing when the permissions could not be read, and reports it', async () => {
    state.held = new Error('fictional');
    const page = await html(MembersPage(north));
    expect(page).toContain('Alice Example');
    expect(page).not.toContain('Invite member');
    expect(state.reported).toEqual(['permissions failed']);
  });

  it('is still a page when the members could not be read', async () => {
    state.members = new Error('fictional');
    const page = await html(MembersPage(north));
    expect(page).toMatch(/<h1[^>]*>Members<\/h1>/);
    expect(state.reported).toEqual(['members prefetch failed']);
  });
});

describe('the roles page', () => {
  it('has the list for everyone, and a new role only for who may manage roles', async () => {
    const reader = await html(RolesPage(north));
    expect(reader).toContain('Existing roles');
    expect(reader).toContain('What the role editors allows');
    expect(reader).not.toContain('New role');
    expect(reader).not.toContain('<form');
    state.held = ['access.roles.manage'];
    const manager = await html(RolesPage(north));
    expect(manager).toContain('New role');
    expect(manager).toContain('Edit role editors');
  });
});

describe('the roles page without an answer', () => {
  it('is still a page, and reports it', async () => {
    state.roles = new Error('fictional');
    expect(await html(RolesPage(north))).toMatch(/<h1[^>]*>Roles<\/h1>/);
    expect(state.reported).toEqual(['roles prefetch failed']);
  });
});

describe('the activity page', () => {
  const none: AuditRecords = { items: [] };
  const joined: AuditRecords = {
    items: [
      {
        id: '00000000-0000-4000-8000-000000000001',
        type: 'tenancy.member.added.v1',
        subject: ALICE,
        occurredAt: '2026-12-15T10:00:00.000Z',
        payload: {},
      },
    ],
  };

  it('says so to who may not read it', async () => {
    const page = await html(ActivityPage(north));
    expect(page).toContain('Your role does not allow you to see the activity of this workspace.');
  });

  it('shows the records to who may read them', async () => {
    state.held = ['audit.records.read'];
    state.activity = joined;
    const page = await html(ActivityPage(north));
    expect(page).toContain('Alice Example joined the workspace.');
  });

  it('names the role an invitation offers, and does without it when the roles are not there', async () => {
    const invited: AuditRecords = {
      items: [
        {
          id: '00000000-0000-4000-8000-000000000002',
          type: 'tenancy.invitation.created.v1',
          subject: ALICE,
          occurredAt: '2026-12-15T10:00:00.000Z',
          payload: { invitedBy: ALICE, role: { kind: 'system', key: 'owner' } },
        },
      ],
    };
    state.activity = invited;
    expect(await html(ActivityPage(north))).toContain(
      'Alice Example invited someone in the role Owner.',
    );
    expect(state.reported).toEqual([]);
    state.roles = new Error('fictional');
    expect(await html(ActivityPage(north))).toContain('Alice Example invited someone.');
    expect(state.reported).toEqual(['activity roles failed']);
  });

  it('says that nothing has happened yet', async () => {
    state.activity = none;
    expect(await html(ActivityPage(north))).toContain('Nothing has happened yet.');
  });

  it('is there while the records load, and says so', async () => {
    const { renderToReadableStream } = await import('react-dom/server');
    const waiting = Promise.withResolvers<AuditRecords>();
    state.activity = waiting.promise;
    const stream = await renderToReadableStream(await ActivityPage(north));
    const parts: AsyncIterator<string> = stream
      .pipeThrough(new TextDecoderStream())
      [Symbol.asyncIterator]();
    const first: unknown = (await parts.next()).value;
    expect(first).toMatch(/<p role="status"[^>]*>Loading the activity…<\/p>/);
    expect(first).toContain('Latest activity');
    waiting.resolve(joined);
    let rest = '';
    for (let part = await parts.next(); part.done !== true; part = await parts.next()) {
      rest += part.value;
    }
    expect(rest).toContain('Alice Example joined the workspace.');
  });

  it('says that the records could not be loaded', async () => {
    state.activity = new Error('fictional');
    expect(await html(ActivityPage(north))).toContain('The activity could not be loaded.');
    expect(state.reported).toEqual(['activity failed']);
  });

  it('says the same when the names of the members could not be loaded', async () => {
    state.activity = joined;
    state.names = new Error('fictional');
    expect(await html(ActivityPage(north))).toContain('The activity could not be loaded.');
    expect(state.reported).toEqual(['activity failed']);
  });
});

describe.each([
  ['members', MembersPage],
  ['roles', RolesPage],
  ['activity', ActivityPage],
])('the %s page', (section, page) => {
  it('leads a signed-out viewer to the login and back', async () => {
    viewer.signedIn = false;
    await expect(page(north)).rejects.toThrow(
      `redirect /auth/login?returnTo=${encodeURIComponent(`/t/north/${section}`)}`,
    );
  });

  it('is not found for who is no member', async () => {
    viewer.member = false;
    await expect(page(north)).rejects.toThrow('not found');
  });
});
