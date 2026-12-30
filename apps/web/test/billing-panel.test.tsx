import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createFormatter, createTranslator, type AbstractIntlMessages } from 'next-intl';
import type * as NextIntl from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { toast } from '@workspace/ui';
import { ApiError } from '@workspace/web-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { billingView } from '../src/lib/billing.ts';
import {
  hostedPageRequestSchema,
  hostedPageSchema,
  subscriptionRenewalSchema,
  type Billing,
} from '../src/lib/tenant-schemas.ts';

// The billing panel with the real English messages; next-intl's helpers stand in for the request's
// locale and time zone. The buttons are a client component: here it renders its first state only
// (its requests go through the BFF routes, covered end to end in e2e/billing.spec.ts).

function isMessages(value: unknown): value is AbstractIntlMessages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const parsed: unknown = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '..', 'messages', 'en.json'), 'utf8'),
);
if (!isMessages(parsed)) throw new Error('messages/en.json is not an object');
const messages = parsed;

vi.mock('next-intl/server', () => ({
  getTranslations: (namespace: string) =>
    Promise.resolve(createTranslator({ locale: 'en', messages, namespace, timeZone: 'UTC' })),
  getFormatter: () => Promise.resolve(createFormatter({ locale: 'en', timeZone: 'UTC' })),
}));
vi.mock('next-intl', async (importOriginal) => {
  const actual = await importOriginal<typeof NextIntl>();
  return {
    ...actual,
    useTranslations: (namespace: string) =>
      actual.createTranslator({ locale: 'en', messages, namespace, timeZone: 'UTC' }),
  };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
// What each request of the buttons does when it fails, in the order they are declared: leaving for a
// hosted page, then changing the renewal.
const failed = vi.hoisted((): ((error: unknown) => void)[] => []);
/** The same for a request that works: called with the answer and what was asked. */
const worked = vi.hoisted((): (((...answer: unknown[]) => void) | undefined)[] => []);
vi.mock('@tanstack/react-query', () => ({
  useMutation: (options: {
    onError: (error: unknown) => void;
    onSuccess?: (...answer: unknown[]) => void;
  }) => {
    failed.push(options.onError);
    worked.push(options.onSuccess);
    return { isPending: false, mutate: () => undefined };
  },
}));

const { BillingPanel } = await import('../src/app/(app)/t/[tenantSlug]/billing/billing-panel.tsx');

async function render(billing: Billing | undefined): Promise<string> {
  return renderToStaticMarkup(await BillingPanel({ tenantSlug: 'north', billing }));
}

const plans = [{ key: 'team', name: 'Team' }];
const none: Billing = { provider: 'fake', plans, subscription: null };
const running = {
  plan: 'team',
  status: 'active',
  cancelAtPeriodEnd: false,
  currentPeriodEnd: '2027-01-28T12:00:00.000Z',
};
const active: Billing = { provider: 'fake', plans, subscription: running };

afterEach(() => {
  failed.length = 0;
  worked.length = 0;
  vi.restoreAllMocks();
});

describe('the billing panel', () => {
  it.each([
    ['active', 'default'],
    ['past-due', 'destructive'],
    ['a-status-to-come', 'secondary'],
  ])('shows the status %s as a %s badge', async (status, variant) => {
    const html = await render({ ...active, subscription: { ...running, status } });
    expect(html).toMatch(new RegExp(`data-variant="${variant}"[^>]*data-testid="billing-status"`));
  });

  it('offers each plan to buy while the tenant has no subscription', async () => {
    const html = await render(none);
    expect(html).toContain('This workspace has no subscription.');
    expect(html).toContain('>Buy Team<');
    expect(html).not.toContain('End the subscription');
    expect(html).not.toContain('Manage payment');
  });

  it('shows the running subscription, when it renews, offers to manage it, and leads to where it ends', async () => {
    const html = await render(active);
    expect(html).toContain('Subscribed to Team');
    expect(html).toContain('data-testid="billing-status">Active<');
    expect(html).toContain('Renews on January 28, 2027.');
    expect(html).toMatch(
      /<a[^>]*href="\/t\/north\/settings\/danger-zone"[^>]*>End the subscription</,
    );
    expect(html).not.toContain('Keep renewing');
    expect(html).toContain('>Manage payment<');
    expect(html).not.toContain('Buy Team');
  });

  it('says when a cancelled subscription ends, and offers to keep it', async () => {
    const html = await render({
      ...active,
      subscription: { ...running, cancelAtPeriodEnd: true },
    });
    expect(html).toContain('Ends on January 28, 2027.');
    expect(html).toContain('>Keep renewing<');
    expect(html).not.toContain('End the subscription');
  });

  it('offers to buy again once a subscription ended', async () => {
    const html = await render({
      ...none,
      subscription: {
        plan: 'team',
        status: 'ended',
        cancelAtPeriodEnd: false,
        currentPeriodEnd: null,
      },
    });
    expect(html).toContain('This workspace has no subscription.');
    expect(html).toContain('>Buy Team<');
  });

  it('shows a status it has no label for by its key, and a price of no plan it knows', async () => {
    const html = await render({
      ...active,
      subscription: {
        plan: null,
        status: 'paused',
        cancelAtPeriodEnd: false,
        currentPeriodEnd: null,
      },
    });
    expect(html).toContain('Subscribed to a price of no known offer');
    expect(html).toContain('data-testid="billing-status">paused<');
    expect(html).not.toContain('billing-renewal');
  });

  it('offers nothing without a payment provider, and says why', async () => {
    const html = await render({ ...none, provider: null });
    expect(html).toContain('No payment provider is set up, so nothing can be bought here.');
    expect(html).not.toContain('Buy Team');
  });

  it('says the subscription could not be loaded', async () => {
    const html = await render(undefined);
    expect(html).toContain('The subscription could not be loaded.');
    expect(html).not.toContain('billing-subscription');
  });

  it('says in a toast which request failed, and a conflict in its own words', async () => {
    const error = vi.spyOn(toast, 'error').mockReturnValue('id');
    await render(active);
    const [leave, renewal] = failed;
    leave?.(new ApiError(502));
    expect(error).toHaveBeenLastCalledWith(
      'The payment page could not be opened. A service did not answer. Try again later.',
    );
    renewal?.(new TypeError('Failed to fetch'));
    expect(error).toHaveBeenLastCalledWith(
      'The subscription could not be changed. There is no connection. Check your network and try again.',
    );
    renewal?.(new ApiError(409));
    expect(error).toHaveBeenLastCalledWith(
      'The subscription changed meanwhile. Reload the page and try again.',
    );
    expect(error).toHaveBeenCalledTimes(3);
  });

  it('says in a toast whether the subscription ends or renews', async () => {
    const success = vi.spyOn(toast, 'success').mockReturnValue('id');
    await render(active);
    const renewal = worked[1];
    renewal?.(undefined, true);
    expect(success).toHaveBeenLastCalledWith('The subscription ends at the end of the period.');
    renewal?.(undefined, false);
    expect(success).toHaveBeenLastCalledWith('The subscription renews again.');
  });

  it('escapes what the services send', async () => {
    const html = await render({ ...none, plans: [{ key: 'team', name: '<b>x</b>' }] });
    expect(html).not.toContain('<b>x</b>');
    expect(html).toContain('Buy &lt;b&gt;x&lt;/b&gt;');
  });
});

describe('billingView', () => {
  it('treats a past-due subscription as running: nothing to buy until it ends', () => {
    const view = billingView({ ...active, subscription: { ...running, status: 'past-due' } });
    expect(view.current?.status).toBe('past-due');
    expect(view.buyable).toEqual([]);
  });

  it('offers no plan without a payment provider', () => {
    expect(billingView({ ...none, provider: null })).toMatchObject({
      configured: false,
      buyable: [],
    });
  });
});

describe('the billing shapes the browser and the services send', () => {
  it('lets the browser go only to an https page, or to plain http on this machine', () => {
    expect(hostedPageSchema.safeParse({ url: 'https://checkout.example.test/c/1' }).success).toBe(
      true,
    );
    expect(hostedPageSchema.safeParse({ url: 'http://127.0.0.1:15406/fake' }).success).toBe(true);
    expect(hostedPageSchema.safeParse({ url: 'http://pay.example.test/c/1' }).success).toBe(false);
    expect(hostedPageSchema.safeParse({ url: 'javascript:alert(1)' }).success).toBe(false);
  });

  it('never takes the page to come back to from the browser', () => {
    expect(hostedPageRequestSchema.safeParse({ page: 'checkout', plan: 'team' }).success).toBe(
      true,
    );
    expect(hostedPageRequestSchema.safeParse({ page: 'portal' }).success).toBe(true);
    expect(
      hostedPageRequestSchema.safeParse({ page: 'portal', returnPath: '/t/elsewhere' }).success,
    ).toBe(false);
    expect(hostedPageRequestSchema.safeParse({ page: 'checkout', plan: 'Team!' }).success).toBe(
      false,
    );
    expect(subscriptionRenewalSchema.safeParse({ cancelAtPeriodEnd: 'yes' }).success).toBe(false);
  });
});
