import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type * as Fallback from '@workspace/web-core/error-fallback';
import type { ErrorFallbackProps } from '@workspace/web-core/error-fallback';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LOCALES } from '../src/i18n/locales.ts';

// The error boundaries of the app (docs/adr/0042, 0047): the root one, and one in each frame, the
// public pages', the app area's and the settings'. Next.js puts a segment's error.tsx inside that segment's
// layout, so a frame's own boundary shows the message inside the frame. No page fails on a request
// a test can make, and a route that fails on purpose would ship in the production build, so these
// tests render each boundary with the props Next.js passes, and the real messages of every
// language. A failure in the root layout itself is outside them: Next.js shows its own page then.

const { fallbacks } = vi.hoisted(() => ({ fallbacks: [] as ErrorFallbackProps[] }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/t/north',
  useSearchParams: () => new URLSearchParams('tab=members'),
}));

// The real fallback, with its props kept, so a test can call the retry the boundary passed.
vi.mock('@workspace/web-core/error-fallback', async (importOriginal) => {
  const actual = await importOriginal<typeof Fallback>();
  return {
    ErrorFallback: (props: ErrorFallbackProps) => {
      fallbacks.push(props);
      return actual.ErrorFallback(props);
    },
  };
});

const APP = path.join(import.meta.dirname, '..', 'src', 'app');

function isMessages(value: unknown): value is AbstractIntlMessages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messagesOf(locale: (typeof LOCALES)[number]): AbstractIntlMessages {
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(import.meta.dirname, '..', 'messages', `${locale}.json`), 'utf8'),
  );
  if (!isMessages(parsed)) throw new Error(`messages/${locale}.json is not an object`);
  return parsed;
}

/** An error page's two texts in a language. */
function errorTexts(messages: AbstractIntlMessages): { title: string; retry: string } {
  const errors = messages['errors'];
  if (!isMessages(errors)) throw new Error('the messages have no errors section');
  const { title, retry } = errors;
  if (typeof title !== 'string' || typeof retry !== 'string') throw new Error('missing texts');
  return { title, retry };
}

interface BoundaryProps {
  readonly error: Error;
  readonly retry: () => void;
  readonly reset: () => void;
}

/** The directories of src/app with a layout: the root and each frame. */
function framesWithLayout(): string[] {
  return readdirSync(APP, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === 'layout.tsx')
    .map((entry) => path.relative(APP, entry.parentPath).replaceAll('\\', '/'))
    .sort();
}

async function boundaryOf(frame: string): Promise<ComponentType<BoundaryProps>> {
  const module = (await import(path.join(APP, frame, 'error.tsx'))) as {
    default: ComponentType<BoundaryProps>;
  };
  return module.default;
}

const FRAMES = [
  '',
  '(app)',
  '(app)/account',
  '(app)/t/[tenantSlug]/(team)',
  '(app)/t/[tenantSlug]/settings',
  '(public)',
];

// Imported once before the tests: a cold import on a busy machine takes longer than a test may.
// One after the other, the root first. This file asks for the root's error.tsx by its full path and
// the frames ask for it as /src/app/error.tsx. When both requests are open at once and Vitest has
// no cached copy yet, the later answer discards the module already loaded and loads it again: two
// different PageErrors, and "are the root one in each frame" fails, now and then.
for (const frame of FRAMES) await boundaryOf(frame);

function render(
  Boundary: ComponentType<BoundaryProps>,
  locale: (typeof LOCALES)[number],
  props: Partial<BoundaryProps> = {},
): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messagesOf(locale)}>
      <Boundary
        error={Object.assign(
          new Error('fictional internal detail: connection to tenancy refused'),
          { digest: 'fictional-digest-123' },
        )}
        retry={props.retry ?? (() => undefined)}
        reset={props.reset ?? (() => undefined)}
      />
    </NextIntlClientProvider>,
  );
}

describe('the error boundaries', () => {
  it('cover the root and every frame: each directory with a layout has an error.tsx', () => {
    const frames = framesWithLayout();
    expect(frames).toEqual(FRAMES);
    for (const frame of frames) expect(existsSync(path.join(APP, frame, 'error.tsx'))).toBe(true);
  });

  it("are the root one in each frame, so each frame shows the root's message", async () => {
    const root = await boundaryOf('');
    for (const frame of FRAMES) expect(await boundaryOf(frame), frame).toBe(root);
  });

  for (const frame of FRAMES) {
    for (const locale of LOCALES) {
      it(`say what happened in ${frame === '' ? 'the root' : frame} in ${locale}, without the error`, async () => {
        const { title, retry } = errorTexts(messagesOf(locale));
        const html = render(await boundaryOf(frame), locale);
        expect(html).toMatch(/^<main[^>]*>/);
        expect(/role="alert"[^>]*>([^<]*)</.exec(html)?.[1]).toBe(title);
        expect(/<button[^>]*>([^<]*)<\/button>/.exec(html)?.[1]).toBe(retry);
        expect(html).toContain(`<noscript><a href="/t/north?tab=members"`);
        expect(html).not.toContain('fictional internal detail');
        expect(html).not.toContain('fictional-digest-123');
      });
    }
  }

  // `reset` would render the failed server components again; `retry` fetches them anew.
  it("retry with Next.js's retry, which fetches the page again, not reset", async () => {
    const retry = vi.fn();
    const reset = vi.fn();
    fallbacks.length = 0;
    render(await boundaryOf('(app)'), 'en', { retry, reset });
    const [shown] = fallbacks;
    shown?.onRetry();
    expect(retry).toHaveBeenCalledOnce();
    expect(reset).not.toHaveBeenCalled();
  });
});
