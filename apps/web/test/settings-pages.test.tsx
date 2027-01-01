import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createFormatter, createTranslator, type AbstractIntlMessages } from 'next-intl';
import type * as NextLink from 'next/link';
import type * as NextIntl from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { toast } from '@workspace/ui';
import { ApiError } from '@workspace/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Profile } from '../src/lib/profile.ts';
import type { Billing } from '../src/lib/tenant-schemas.ts';
import type { TwoFactorStatus } from '../src/lib/two-factor.ts';

// The settings pages' first render, as the server sends it, in every state of their data; what their
// buttons do is covered in e2e/settings.spec.ts.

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
    profile?: unknown;
    twoFactor?: unknown;
    billing?: unknown;
    subscription?: unknown;
    member: boolean;
    signedIn: boolean;
    linkPending: boolean;
  } => ({ pathname: '/account', member: true, signedIn: true, linkPending: false }),
);
const failed = vi.hoisted((): ((error: unknown) => void)[] => []);

vi.mock('next-intl/server', () => ({
  getLocale: () => Promise.resolve('en'),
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
vi.mock('next/link', async (importOriginal) => ({
  ...(await importOriginal<typeof NextLink>()),
  useLinkStatus: () => ({ pending: state.linkPending }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ refresh: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('@tanstack/react-query', () => ({
  useMutation: (options: { onError: (error: unknown) => void }) => {
    failed.push(options.onError);
    return { isPending: false, isError: false, mutate: () => undefined };
  },
}));
/** The data, or its failure when it is an Error. */
const given = (value: unknown): Promise<unknown> =>
  value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
vi.mock('../src/server/session.ts', () => ({
  currentUser: () =>
    Promise.resolve(state.signedIn ? { subject: 'fictional-id', username: 'alice' } : undefined),
}));
vi.mock('../src/server/account-data.ts', () => ({
  myProfile: () => given(state.profile),
  twoFactorStatus: () => given(state.twoFactor),
}));
vi.mock('../src/server/tenant-data.ts', () => ({
  tenantBySlug: () => Promise.resolve(state.member ? TENANT : undefined),
  billingOf: () => given(state.billing),
  emailSubscriptionOf: () => given(state.subscription),
  reportFailure: () => Promise.resolve(),
}));

const { default: AccountPage } = await import('../src/app/(app)/account/page.tsx');
const { default: AccountDanger } = await import('../src/app/(app)/account/danger-zone/page.tsx');
const { default: AccountSecurity } = await import('../src/app/(app)/account/security/page.tsx');
const { default: General } =
  await import('../src/app/(app)/t/[tenantSlug]/settings/general/page.tsx');
const { default: Danger } =
  await import('../src/app/(app)/t/[tenantSlug]/settings/danger-zone/page.tsx');
const { default: AccountGeneral } = await import('../src/app/(app)/account/general/page.tsx');
const { default: TenantProfile } =
  await import('../src/app/(app)/t/[tenantSlug]/settings/profile/page.tsx');
const { default: TenantSecurity } =
  await import('../src/app/(app)/t/[tenantSlug]/settings/security/page.tsx');
const { default: SettingsIndex } =
  await import('../src/app/(app)/t/[tenantSlug]/settings/page.tsx');
const { PermissionsProvider } = await import('../src/app/_shell/permissions.tsx');
const { SettingsNav } = await import('../src/app/(app)/_settings/settings-nav.tsx');
const { SettingsPage } = await import('../src/app/(app)/_settings/settings-frame.tsx');
const { SettingsBackLink } = await import('../src/app/_shell/settings-back-link.tsx');

/** Renders a page whose outer component is async, as the server does. */
async function html(page: Promise<React.ReactNode>): Promise<string> {
  const { renderToReadableStream } = await import('react-dom/server');
  const stream = await renderToReadableStream(await page);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll('<!-- -->', '');
}
const north = { params: Promise.resolve({ tenantSlug: 'north' }) };
const alice: Profile = {
  username: 'alice',
  name: 'Alice Example',
  email: 'alice@example.test',
  emailVerified: true,
};
const off: TwoFactorStatus = { enabled: false, recoveryCodes: undefined, signedInRecently: true };
const on: TwoFactorStatus = {
  enabled: true,
  recoveryCodes: { remaining: 9, total: 12 },
  signedInRecently: true,
};
const running: Billing = {
  provider: 'fake',
  plans: [{ key: 'team', name: 'Team' }],
  subscription: {
    plan: 'team',
    status: 'active',
    cancelAtPeriodEnd: false,
    currentPeriodEnd: '2027-01-28T12:00:00.000Z',
  },
};
/** The opening tag of the button with a text. */
const button = (page: string, text: string): string =>
  new RegExp(`<button[^>]*>(?=${text}</button>)`).exec(page)?.[0] ?? '';

beforeEach(() => {
  state.twoFactor = off;
});
afterEach(() => {
  failed.length = 0;
  Object.assign(state, {
    pathname: '/account',
    member: true,
    signedIn: true,
    linkPending: false,
  });
  vi.restoreAllMocks();
});

describe('the settings navigation', () => {
  it('has an icon for every section, marks the one shown, and shows the danger zone in red', () => {
    state.pathname = '/t/north/settings/security';
    const nav = renderToStaticMarkup(
      <PermissionsProvider held={['audit.records.read']}>
        <SettingsNav tenantSlug="north" />
      </PermissionsProvider>,
    );
    const links = [...nav.matchAll(/<a[^>]*>.*?<\/a>/g)].map((match) => match[0]);
    expect(links).toHaveLength(7);
    for (const link of links) expect(link).toContain('<svg');
    expect(links.filter((link) => link.includes('aria-current="page"'))).toEqual([links[5]]);
    expect(links[5]).toContain('border-primary');
    expect(links[6]).toContain('text-destructive');
    expect(links[6]).toContain('href="/t/north/settings/danger-zone"');
  });

  it('leads to the activity only who may read it, and the account to no page of a tenant', () => {
    const nav = renderToStaticMarkup(<SettingsNav tenantSlug="north" />);
    expect(nav).toContain('href="/t/north/settings/members"');
    expect(nav).toContain('href="/t/north/settings/roles"');
    expect(nav).not.toContain('/settings/activity');
    expect(renderToStaticMarkup(<SettingsNav />).match(/<a /g)).toHaveLength(4);
  });

  it('turns a spinner in the link whose page is loading', () => {
    expect(renderToStaticMarkup(<SettingsNav />)).not.toContain('animate-spin');
    state.linkPending = true;
    expect(renderToStaticMarkup(<SettingsNav />)).toContain('animate-spin');
  });

  it('comes with a way back in the header, on settings pages only', () => {
    expect(renderToStaticMarkup(<SettingsBackLink />)).toContain('href="/app"');
    state.pathname = '/t/north/settings/general';
    expect(renderToStaticMarkup(<SettingsBackLink />)).toContain('href="/t/north"');
    state.pathname = '/t/north';
    expect(renderToStaticMarkup(<SettingsBackLink />)).toBe('');
  });

  it('names each page once, as its heading', async () => {
    const page = await html(SettingsPage({ section: 'general', children: null }));
    expect(page.match(/<h1[^>]*>General<\/h1>/g)).toHaveLength(1);
  });
});

describe('the profile page', () => {
  it('shows the name to edit, the address read-only and why, and nothing to save yet', async () => {
    state.profile = alice;
    const page = await html(AccountPage());
    expect(page).toMatch(/<input[^>]*name="name"[^>]*value="Alice Example"/);
    expect(/<input[^>]*type="email"[^>]*>/.exec(page)?.[0]).toMatch(/readOnly=""/i);
    expect(page).toContain('it cannot be changed here.');
    expect(button(page, 'Save changes')).toContain('disabled=""');
    expect(page).toMatch(/data-testid="username"[^>]*>alice</);
    expect(page).toMatch(/data-testid="user-id"[^>]*>fictional-id</);
  });

  it('says that the profile could not be loaded, and still shows who is signed in', async () => {
    state.profile = new ApiError(502);
    const page = await html(AccountPage());
    expect(page).toContain('Your profile could not be loaded.');
    expect(page).not.toContain('data-testid="profile-form"');
    expect(page).toMatch(/data-testid="username"[^>]*>alice</);
  });
});

describe('the security page', () => {
  it('offers the password email to the verified address', async () => {
    state.profile = alice;
    const page = await html(AccountSecurity());
    expect(page).toContain('The email goes to alice@example.test.');
    expect(button(page, 'Send reset email')).toContain('type="button"');
    expect(button(page, 'Send reset email')).not.toContain('disabled=""');
  });

  it.each([
    ['an unverified address', { ...alice, emailVerified: false }],
    ['no address', { username: 'alice', name: '', emailVerified: false }],
  ])('offers none for %s, and says why', async (_, profile) => {
    state.profile = profile;
    const page = await html(AccountSecurity());
    expect(page).toContain('Your account has no verified email address to send it to.');
    expect(button(page, 'Send reset email')).toContain('disabled=""');
  });

  it('says that the account could not be loaded', async () => {
    state.profile = new ApiError(502);
    const page = await html(AccountSecurity());
    expect(page).toContain('Your account could not be loaded.');
    expect(page).not.toContain('Send reset email');
  });

  it('says in a toast why no email went out: too soon, the daily limit, no address', async () => {
    const error = vi.spyOn(toast, 'error').mockReturnValue('id');
    const warning = vi.spyOn(toast, 'warning').mockReturnValue('id');
    state.profile = alice;
    await html(AccountSecurity());
    const [fail] = failed;
    fail?.(new ApiError(429));
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining('Wait a minute'));
    fail?.(new ApiError(422));
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining('no verified email address'));
    fail?.(new ApiError(429, { code: 'daily-limit' }));
    expect(warning).toHaveBeenLastCalledWith(
      'The email could not be sent. The limit for today is reached. Try again tomorrow.',
    );
  });
});

describe('the two-factor card', () => {
  const card = async (status: unknown): Promise<string> => {
    state.profile = alice;
    state.twoFactor = status;
    state.pathname = '/account/security';
    const page = await html(AccountSecurity());
    return page.slice(page.indexOf('data-testid="two-factor"'));
  };

  it('offers to set it up when it is off, as a link that needs no script', async () => {
    const page = await card(off);
    expect(page).toMatch(
      /data-variant="secondary"[^>]*data-testid="two-factor-status"[^>]*>Not enabled</,
    );
    expect(page).toContain(
      'href="/auth/two-factor?action=setup&amp;returnTo=%2Faccount%2Fsecurity"',
    );
    expect(page).not.toContain('Turn off');
    expect(page).not.toContain('codes left');
  });

  it('shows how many recovery codes are left, new ones and turning it off behind questions', async () => {
    const page = await card(on);
    expect(page).toMatch(
      /data-variant="default"[^>]*data-testid="two-factor-status"[^>]*>Enabled</,
    );
    expect(page).toContain('9 of 12 codes left');
    expect(button(page, 'Create new codes')).toContain('aria-haspopup="dialog"');
    expect(button(page, 'Turn off')).toContain('aria-haspopup="dialog"');
    expect(page).not.toContain('role="alert"');
  });

  it('leads to a new sign-in before turning it off when the last one is older', async () => {
    const page = await card({ ...on, signedInRecently: false });
    expect(page).toContain('href="/auth/two-factor?action=confirm&amp;returnTo=');
    expect(button(page, 'Turn off')).toBe('');
  });

  it.each([
    [{ remaining: 4, total: 12 }, undefined],
    [{ remaining: 3, total: 12 }, 'You have few recovery codes left.'],
    [{ remaining: 0, total: 12 }, 'You have no recovery codes.'],
    [undefined, 'You have no recovery codes.'],
  ])('with %o left warns: %s', async (recoveryCodes, warning) => {
    const page = await card({ ...on, recoveryCodes });
    if (warning === undefined) expect(page).not.toContain('You have');
    else expect(page).toContain(warning);
    // Without a list there is nothing to replace, so nothing to ask.
    expect(page.includes('Create recovery codes</a>')).toBe(recoveryCodes === undefined);
  });

  it('says that the state could not be loaded, and offers nothing', async () => {
    const page = await card(new ApiError(502));
    expect(page).toContain('The state of two-factor authentication could not be loaded.');
    expect(page).not.toContain('two-factor-status');
    expect(page).not.toContain('/auth/two-factor');
  });
});

describe('the general page of a tenant', () => {
  it('shows the tenant, the language and theme, and the email switch', async () => {
    state.subscription = { subscribed: false };
    const page = await html(General(north));
    expect(page).toMatch(/data-testid="settings-tenant-name"[^>]*>North</);
    expect(page).toContain('action="/preferences/locale"');
    expect(page).toContain('name="returnTo" value="/t/north/settings/general"');
    expect(page).toContain('data-testid="email-subscription"');
  });

  it('leaves the switch out for a role that may not see notifications, and says a failure', async () => {
    state.subscription = 'hidden';
    expect(await html(General(north))).not.toContain('Email notifications');
    state.subscription = new ApiError(502);
    const page = await html(General(north));
    expect(page).toContain('The choice could not be loaded.');
    expect(page).not.toContain('data-testid="email-subscription"');
  });
});

describe('the danger zone', () => {
  it('ends a running subscription, behind a question', async () => {
    state.billing = running;
    const page = await html(Danger(north));
    expect(page).toContain('border-destructive');
    expect(button(page, 'End subscription')).toContain('aria-haspopup="dialog"');
  });

  it.each([
    ['no subscription', { ...running, subscription: null }, 'this workspace has no subscription'],
    ['a role that may not see it', 'hidden', 'Your role does not allow any of the actions here.'],
    ['a service that did not answer', new ApiError(502), 'The subscription could not be loaded.'],
    [
      'a subscription that ends already',
      { ...running, subscription: { ...running.subscription, cancelAtPeriodEnd: true } },
      'The subscription ends on January 28, 2027.',
    ],
  ])('offers no button for %s, and says why', async (_, billing, text) => {
    state.billing = billing;
    const page = await html(Danger(north));
    expect(page).toContain(text);
    expect(page).not.toContain('<button');
  });

  it('has nothing for the account yet', async () => {
    expect(await html(AccountDanger())).toContain('There is nothing to end for your account.');
  });
});

describe('who may see the settings', () => {
  it.each([
    ['/account', () => AccountPage()],
    ['/account/general', () => AccountGeneral()],
    ['/account/security', () => AccountSecurity()],
    ['/account/danger-zone', () => AccountDanger()],
    ['/t/north/settings/general', () => General(north)],
    ['/t/north/settings/profile', () => TenantProfile(north)],
    ['/t/north/settings/security', () => TenantSecurity(north)],
    ['/t/north/settings/danger-zone', () => Danger(north)],
  ])('signed out, %s leads to the login and back to itself', async (address, page) => {
    state.signedIn = false;
    await expect(page()).rejects.toThrow(
      `redirect /auth/login?returnTo=${encodeURIComponent(address)}`,
    );
  });

  it.each([
    ['general', General],
    ['profile', TenantProfile],
    ['security', TenantSecurity],
    ['danger-zone', Danger],
  ])('the %s page of a tenant the viewer is no member of is not found', async (_, page) => {
    state.member = false;
    await expect(page(north)).rejects.toThrow('not found');
  });

  it('the settings themselves lead to their first section', async () => {
    await expect(SettingsIndex(north)).rejects.toThrow('redirect /t/north/settings/general');
  });
});
