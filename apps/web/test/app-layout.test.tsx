import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import type * as NextIntl from 'next-intl';
import { renderToReadableStream } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The app area's frame (docs/adr/0025, 0051) when the tenancy service or Keycloak does not answer: the
// page still renders, and so does everything the frame can say without them.

function isMessages(value: unknown): value is AbstractIntlMessages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const parsed: unknown = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '..', 'messages', 'en.json'), 'utf8'),
);
if (!isMessages(parsed)) throw new Error('messages/en.json is not an object');
const messages = parsed;

const state = vi.hoisted((): { tenants: unknown; profile: unknown; reported: string[] } => ({
  tenants: [],
  profile: undefined,
  reported: [],
}));

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({
  getTranslations: (namespace: string) =>
    Promise.resolve(createTranslator({ locale: 'en', messages, namespace, timeZone: 'UTC' })),
}));
vi.mock('next-intl', async (importOriginal) => {
  const actual = await importOriginal<typeof NextIntl>();
  return {
    ...actual,
    useLocale: () => 'en',
    useTranslations: (namespace: string) =>
      actual.createTranslator({ locale: 'en', messages, namespace, timeZone: 'UTC' }),
  };
});
vi.mock('next/navigation', () => ({
  usePathname: () => '/t/north',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: undefined }) }));
vi.mock('../src/server/session.ts', () => ({
  currentUser: () => Promise.resolve({ subject: 'fictional-id', username: 'alice' }),
  sidebarPreference: () => Promise.resolve({ cookieName: '__Host-x-sidebar', collapsed: false }),
}));
vi.mock('../src/server/account-data.ts', () => ({
  headerProfile: () => Promise.resolve(state.profile),
}));
vi.mock('../src/server/tenant-data.ts', () => ({
  myTenants: () =>
    state.tenants instanceof Error ? Promise.reject(state.tenants) : Promise.resolve(state.tenants),
  reportFailure: (what: string) => {
    state.reported.push(what);
    return Promise.resolve();
  },
}));

const { default: AppLayout } = await import('../src/app/(app)/layout.tsx');

async function html(): Promise<string> {
  const stream = await renderToReadableStream(await AppLayout({ children: <main>The page</main> }));
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll('<!-- -->', '');
}

afterEach(() => {
  Object.assign(state, { tenants: [], profile: undefined });
  state.reported.length = 0;
});

describe("the app area's frame", () => {
  it('shows the workspace and who is signed in', async () => {
    state.tenants = [{ slug: 'north', name: 'North', status: 'active' }];
    state.profile = { username: 'alice', name: 'Alice Example', email: 'alice@example.test' };
    const page = await html();
    expect(page).toMatch(/data-testid="workspace-name"[^>]*>North</);
    expect(page).toContain('Alice Example');
    expect(page).toContain('href="/t/north/billing"');
    expect(state.reported).toEqual([]);
  });

  it('keeps the page, the way home and signing out when neither service answers', async () => {
    state.tenants = new Error('no answer');
    const page = await html();
    expect(page).toContain('The page');
    expect(page).toContain('href="/app"');
    expect(page).toContain('action="/auth/logout"');
    expect(page).not.toContain('href="/t/');
    expect(page).toContain('alice');
    expect(state.reported).toEqual(['navigation tenants failed']);
  });
});
