import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createFormatter, createTranslator, type AbstractIntlMessages } from 'next-intl';
import type * as NextIntl from 'next-intl';
import { SidebarProvider } from '@workspace/ui';
import { ApiError } from '@workspace/web-core';
import { renderToReadableStream, renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Billing } from '../src/lib/tenant-schemas.ts';

// The sidebar, the header's user and title, and the pages they add (docs/adr/0051), as the server sends
// them. What opens, closes and moves is covered in e2e/shell.spec.ts.

function isMessages(value: unknown): value is AbstractIntlMessages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const parsed: unknown = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '..', 'messages', 'en.json'), 'utf8'),
);
if (!isMessages(parsed)) throw new Error('messages/en.json is not an object');
const messages = parsed;

const TENANT = { id: '0a0a0a0a-0000-4000-8000-00000000000a', slug: 'north', name: 'North' };
const state = vi.hoisted(
  (): {
    pathname: string;
    upgrade?: { available: boolean };
    /** What the browser learned about the viewer: their permissions, or nothing yet. */
    permissions?: { permissions: string[] };
    held?: unknown;
    member: boolean;
    signedIn: boolean;
    billing?: unknown;
    entitlements?: unknown;
    asked: unknown[];
    /** Whether the tab is just back from the checkout, and how the offer is asked for again. */
    backFromCheckout: boolean;
    offer?: {
      staleTime?: number;
      refetchInterval?: (query: { state: { data?: { available: boolean } } }) => number | false;
    };
    /** When the answer the server gave was made. */
    answeredAt?: number | undefined;
  } => ({ pathname: '/app', member: true, signedIn: true, asked: [], backFromCheckout: false }),
);

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({
  getTranslations: (namespace: string) =>
    Promise.resolve(createTranslator({ locale: 'en', messages, namespace, timeZone: 'UTC' })),
  getFormatter: () => Promise.resolve(createFormatter({ locale: 'en', timeZone: 'UTC' })),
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
  usePathname: () => state.pathname,
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('@tanstack/react-query', () => ({
  // As TanStack Query does it: what the server gave is the answer, and nothing is asked.
  useQuery: (options: {
    queryKey: readonly unknown[];
    initialData?: unknown;
    initialDataUpdatedAt?: number;
    staleTime?: number;
    refetchInterval?: (query: { state: { data?: { available: boolean } } }) => number | false;
  }) => {
    if (options.queryKey[0] === 'upgrade') state.offer = options;
    if (options.initialData !== undefined) {
      state.answeredAt = options.initialDataUpdatedAt;
      return { data: options.initialData };
    }
    state.asked.push(options.queryKey);
    return { data: options.queryKey[0] === 'permissions' ? state.permissions : state.upgrade };
  },
  useMutation: () => ({ isPending: false, isError: false, mutate: () => undefined }),
}));
const given = (value: unknown): Promise<unknown> =>
  value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
vi.mock('../src/lib/checkout-return.ts', () => ({
  tabCheckoutReturn: { isRecent: () => state.backFromCheckout, leave: () => undefined },
}));
vi.mock('../src/server/session.ts', () => ({
  currentUser: () =>
    Promise.resolve(state.signedIn ? { subject: 'fictional-id', username: 'alice' } : undefined),
}));
vi.mock('../src/server/runtime.ts', () => ({
  webRuntime: () => Promise.resolve({ logger: { error: () => undefined } }),
}));
vi.mock('../src/server/access-token.ts', () => ({
  NotSignedInError: class NotSignedInError extends Error {},
}));
vi.mock('../src/server/tenant-data.ts', () => ({
  tenantBySlug: () => Promise.resolve(state.member ? TENANT : undefined),
  billingOf: () => given(state.billing),
  entitlementsOf: () => given(state.entitlements),
  permissionsOf: () => given(state.held),
  reportFailure: () => Promise.resolve(),
}));

const { AppSidebar } = await import('../src/app/_shell/app-sidebar.tsx');
const { UserMenu } = await import('../src/app/_shell/user-menu.tsx');
const { PageTitle } = await import('../src/app/_shell/page-title.tsx');
const { default: Projects } = await import('../src/app/(app)/t/[tenantSlug]/projects/page.tsx');
const { default: BillingPage } = await import('../src/app/(app)/t/[tenantSlug]/billing/page.tsx');
const { GET } = await import('../src/app/api/tenants/[tenantSlug]/billing/upgrade/route.ts');
const { GET: getPermissions } =
  await import('../src/app/api/tenants/[tenantSlug]/permissions/route.ts');

const north = { params: Promise.resolve({ tenantSlug: 'north' }) };
const tenants = [
  { slug: 'north', name: 'North Star' },
  { slug: 'south', name: 'South' },
];

function sidebar(
  list = tenants,
  signedIn = true,
  permissions?: { tenantSlug: string; held: string[]; at: number },
): string {
  return renderToStaticMarkup(
    <SidebarProvider open onOpenChange={() => undefined}>
      <AppSidebar
        tenants={list}
        signedIn={signedIn}
        {...(permissions === undefined ? {} : { permissions })}
      />
    </SidebarProvider>,
  );
}

async function html(page: Promise<React.ReactNode>): Promise<string> {
  const stream = await renderToReadableStream(await page);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll('<!-- -->', '');
}

const forSale: Billing = {
  provider: 'fake',
  plans: [{ key: 'team', name: 'Team' }],
  subscription: null,
};

afterEach(() => {
  Object.assign(state, {
    pathname: '/app',
    member: true,
    signedIn: true,
    upgrade: undefined,
    billing: undefined,
    entitlements: undefined,
    permissions: undefined,
    held: undefined,
    asked: [],
  });
});

describe('the sidebar', () => {
  it("shows the page's workspace with its initials, and offers the others", () => {
    state.pathname = '/t/north/projects';
    const page = sidebar();
    expect(page).toMatch(/data-testid="workspace-name"[^>]*>North Star</);
    expect(page).toMatch(/data-slot="avatar-fallback"[^>]*>NS</);
    expect(page).toContain('<option');
    expect(page).toMatch(/<a[^>]*aria-current="page"[^>]*href="\/t\/north\/projects"/);
  });

  it('offers no choice of one workspace, and none at all without any', () => {
    expect(sidebar(tenants.slice(0, 1))).not.toContain('<option');
    const none = sidebar([]);
    expect(none).not.toContain('data-testid="workspace-name"');
    expect(none).not.toContain('/t/');
    expect(none).toContain('href="/account/general"');
  });

  it('signs out with a plain form, which needs no script; a visitor has nothing to sign out of', () => {
    expect(sidebar()).toMatch(
      /<form action="\/auth\/logout" method="post"><button[^>]*type="submit"/,
    );
    expect(sidebar([], false)).not.toContain('/auth/logout');
  });

  it('has the members and roles for everyone, and the activity once the viewer may read it', () => {
    state.pathname = '/t/south/activity';
    const reader = sidebar();
    expect(reader).toContain('href="/t/south/members"');
    expect(reader).toContain('href="/t/south/roles"');
    expect(reader).not.toContain('href="/t/south/activity"');
    expect(state.asked).toContainEqual(['permissions', 'south']);
    state.permissions = { permissions: ['access.roles.manage'] };
    expect(sidebar()).not.toContain('href="/t/south/activity"');
    state.permissions = { permissions: ['audit.records.read'] };
    expect(sidebar()).toMatch(/<a[^>]*aria-current="page"[^>]*href="\/t\/south\/activity"/);
  });

  it('takes the permissions of the workspace the page was loaded with from the server', () => {
    state.pathname = '/t/south';
    const activity = 'href="/t/south/activity"';
    const held = ['audit.records.read'];
    const at = Date.UTC(2027, 0, 2);
    expect(sidebar(tenants, true, { tenantSlug: 'south', held, at })).toContain(activity);
    // As old as it is: a tab open for hours must not take it for a new one.
    expect(state.answeredAt).toBe(at);
    expect(sidebar(tenants, true, { tenantSlug: 'south', held: [], at })).not.toContain(activity);
    expect(state.asked).not.toContainEqual(['permissions', 'south']);
    // Those of another workspace do not count here.
    expect(sidebar(tenants, true, { tenantSlug: 'north', held, at })).not.toContain(activity);
    expect(state.asked).toContainEqual(['permissions', 'south']);
  });

  it('asks for no permissions without a workspace', () => {
    sidebar([]);
    expect(state.asked).toEqual([]);
  });

  it('asks for the offer again only just after a checkout, and only while it stands', () => {
    state.pathname = '/t/south';
    sidebar();
    const again = (data?: { available: boolean }) =>
      state.offer?.refetchInterval?.({ state: data === undefined ? {} : { data } });
    expect(state.offer?.staleTime).toBe(5 * 60_000);
    expect(again({ available: true })).toBe(false);
    state.backFromCheckout = true;
    expect(again({ available: true })).toBe(3_000);
    expect(again({ available: false })).toBe(false);
    expect(again()).toBe(false);
    state.backFromCheckout = false;
  });

  it('offers an upgrade of the workspace shown only once there is one', () => {
    state.pathname = '/t/south';
    expect(sidebar()).not.toContain('data-testid="upgrade"');
    expect(state.asked).toContainEqual(['upgrade', 'south']);
    state.upgrade = { available: false };
    expect(sidebar()).not.toContain('data-testid="upgrade"');
    state.upgrade = { available: true };
    const page = sidebar();
    expect(page).toContain('Unlock all features');
    expect(page).toMatch(
      /<a[^>]*href="\/t\/south\/billing"[^>]*data-testid="upgrade"|<a[^>]*data-testid="upgrade"[^>]*href="\/t\/south\/billing"/,
    );
  });
});

describe("the header's user", () => {
  it('has the full name, the address and the initials', () => {
    const user = { username: 'alice', name: 'Alice Example', email: 'alice@example.test' };
    const menu = renderToStaticMarkup(<UserMenu user={user} />);
    expect(menu).toMatch(/data-slot="avatar-fallback"[^>]*>AE</);
    expect(menu).toContain('Alice Example');
    expect(menu).toContain('alice@example.test');
  });

  it('has the username when Keycloak gave no name or did not answer', () => {
    for (const user of [{ username: 'alice' }, { username: 'alice', name: '' }]) {
      const menu = renderToStaticMarkup(<UserMenu user={user} />);
      expect(menu).toMatch(/data-slot="avatar-fallback"[^>]*>A</);
      expect(menu).toContain('alice');
    }
  });
});

describe("the header's title", () => {
  it('names the page, and nothing on a page it does not know', () => {
    state.pathname = '/t/north/billing';
    expect(renderToStaticMarkup(<PageTitle />)).toContain('>Billing</p>');
    state.pathname = '/t/north/nowhere';
    expect(renderToStaticMarkup(<PageTitle />)).toMatch(/><\/p>$/);
  });
});

describe('the projects page', () => {
  it('is empty and says so', async () => {
    expect(await html(Projects(north))).toContain('No projects yet');
  });
});

describe('the billing page', () => {
  it('shows the plan and the subscription', async () => {
    state.entitlements = { plan: { key: 'free', name: 'Free' }, features: [], meters: [] };
    state.billing = forSale;
    const page = await html(BillingPage(north));
    expect(page).toMatch(/data-testid="tenant-plan"[^>]*>Free</);
    expect(page).toContain('Buy Team');
    expect(page).not.toContain('data-testid="billing-hidden"');
  });

  it('says so when a service did not answer, and when the role may see neither', async () => {
    state.entitlements = new ApiError(502);
    state.billing = new ApiError(502);
    const failed = await html(BillingPage(north));
    expect(failed.match(/could not be loaded/g)?.length).toBe(2);
    state.entitlements = 'hidden';
    state.billing = 'hidden';
    const hidden = await html(BillingPage(north));
    expect(hidden).toContain('data-testid="billing-hidden"');
    expect(hidden).not.toContain('Buy Team');
  });
});

describe.each([
  ['projects', Projects],
  ['billing', BillingPage],
])("who may see a tenant's %s", (name, page) => {
  it('sends a visitor to the login and back, and hides it from everyone but members', async () => {
    state.member = false;
    await expect(page(north)).rejects.toThrow('not found');
    state.signedIn = false;
    await expect(page(north)).rejects.toThrow(
      `redirect /auth/login?returnTo=${encodeURIComponent(`/t/north/${name}`)}`,
    );
  });
});

describe('GET /api/tenants/{slug}/billing/upgrade', () => {
  const ask = (): Promise<Response> => GET(new Request('http://web.example.test/x'), north);

  it.each([
    ['a plan to buy', forSale, true],
    ['a running subscription', { ...forSale, subscription: running('active') }, false],
    ['one that ended', { ...forSale, subscription: running('ended') }, true],
    ['no payment provider', { ...forSale, provider: null }, false],
    ['a role that may not see it', 'hidden', false],
  ])('answers for %s', async (_, billing, available) => {
    state.billing = billing;
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ available });
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('knows no tenant the viewer is no member of, and passes a failure on', async () => {
    state.billing = forSale;
    state.member = false;
    expect((await ask()).status).toBe(404);
    state.member = true;
    state.billing = new ApiError(503);
    expect((await ask()).status).toBe(502);
  });
});

describe('GET /api/tenants/{slug}/permissions', () => {
  const ask = (): Promise<Response> =>
    getPermissions(new Request('http://web.example.test/x'), north);

  it("answers with the viewer's own, and keeps them out of every cache", async () => {
    state.held = new Set(['audit.records.read', 'access.roles.read']);
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      permissions: ['audit.records.read', 'access.roles.read'],
    });
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('knows no tenant the viewer is no member of, and passes a failure on', async () => {
    state.held = new Set(['audit.records.read']);
    state.member = false;
    expect((await ask()).status).toBe(404);
    state.member = true;
    state.held = new ApiError(503);
    expect((await ask()).status).toBe(502);
  });
});

function running(status: string): NonNullable<Billing['subscription']> {
  return {
    plan: 'team',
    status,
    cancelAtPeriodEnd: false,
    currentPeriodEnd: '2027-01-28T12:00:00.000Z',
  };
}
