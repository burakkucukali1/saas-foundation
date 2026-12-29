import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createFormatter, createTranslator, type AbstractIntlMessages } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Entitlements } from '../src/lib/tenant-schemas.ts';

// The plan panel with the real English messages; next-intl's server helpers stand in for the
// request's locale, which the tests choose here.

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
    Promise.resolve(createTranslator({ locale: 'en', messages, namespace })),
  getFormatter: () => Promise.resolve(createFormatter({ locale: 'en' })),
}));

const { PlanPanel } = await import('../src/app/(app)/t/[tenantSlug]/plan-panel.tsx');

async function render(entitlements: Entitlements | undefined): Promise<string> {
  return renderToStaticMarkup(await PlanPanel({ entitlements }));
}

const free: Entitlements = {
  plan: { key: 'free', name: 'Free' },
  features: [],
  meters: [
    { meter: 'members', limit: 3, used: 2 },
    { meter: 'api-calls', limit: 1000, used: 1000 },
  ],
};

describe('the plan panel', () => {
  it('shows the plan and each meter with its limit', async () => {
    const html = await render(free);
    expect(html).toContain('data-testid="tenant-plan"');
    expect(html).toContain('>Free<');
    expect(html).toContain('Members');
    expect(html).toContain('2 of 3');
    expect(html).toContain('API calls this month');
    expect(html).toContain('1,000 of 1,000');
  });

  it('shows unlimited usage without a limit', async () => {
    const html = await render({
      ...free,
      meters: [{ meter: 'members', limit: null, used: 12_000 }],
    });
    expect(html).toContain('12,000 (unlimited)');
  });

  it('shows the key of a meter it has no label for', async () => {
    const html = await render({ ...free, meters: [{ meter: 'storage-gb', limit: 5, used: 1 }] });
    expect(html).toContain('<dt>storage-gb</dt>');
  });

  it('says the plan could not be loaded, and shows no plan', async () => {
    const html = await render(undefined);
    expect(html).toContain('The plan could not be loaded.');
    expect(html).not.toContain('tenant-plan');
  });
});
