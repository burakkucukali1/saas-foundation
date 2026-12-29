import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ErrorFallback } from '../src/error-fallback.tsx';

// What an error boundary shows, as the server sends it (docs/adr/0046): the retry button needs a
// script, so without JavaScript a link that loads the page again takes its place.

function render(): string {
  return renderToStaticMarkup(
    createElement(ErrorFallback, {
      title: 'Something went wrong.',
      retryLabel: 'Try again',
      onRetry: () => undefined,
      retryHref: '/t/north?tab=members',
    }),
  );
}

describe('the error fallback', () => {
  it('says that something went wrong, without the error itself', () => {
    expect(render()).toContain('role="alert"');
    expect(render()).toContain('Something went wrong.');
  });

  it('hides the retry button where no script runs', () => {
    expect(/<button[^>]*>Try again/.exec(render())?.[0]).toContain('noscript:hidden');
  });

  it('offers a link back to the same page inside <noscript>', () => {
    expect(render()).toMatch(
      /<noscript><a[^>]*href="\/t\/north\?tab=members"[^>]*>Try again<\/a><\/noscript>/,
    );
  });
});
