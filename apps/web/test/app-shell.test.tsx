import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AppShell, CONTENT_ID, SIDEBAR_ID } from '../src/app/_shell/app-shell.tsx';

// The frame's first render (docs/adr/0025), as the server sends it: what screen readers and the
// keyboard get before any script runs. Toggling and remembering the state are covered in
// e2e/layout.spec.ts.

function render(initiallyCollapsed: boolean): string {
  return renderToStaticMarkup(
    <AppShell
      sidebarCookieName="__Host-north-star-sidebar"
      initiallyCollapsed={initiallyCollapsed}
      labels={{ skipToContent: 'Skip to content', menu: 'Menu', navigation: 'Main navigation' }}
      title="North Star"
      actions={<span>actions</span>}
      navigation={<a href="/">Home</a>}
    >
      <main>Page</main>
    </AppShell>,
  );
}

describe('the app shell', () => {
  it('starts with a link that skips to the content', () => {
    const html = render(false);
    expect(html.indexOf(`href="#${CONTENT_ID}"`)).toBeLessThan(html.indexOf('<header'));
    expect(html).toContain(`id="${CONTENT_ID}" tabindex="-1"`);
  });

  it('names the navigation, and the menu button says which element it opens and whether it is open', () => {
    const html = render(false);
    const button = /<button[^>]*>Menu/.exec(html)?.[0] ?? '';
    expect(button).toContain('aria-expanded="true"');
    expect(button).toContain(`aria-controls="${SIDEBAR_ID}"`);
    const nav = /<nav[^>]*>/.exec(html)?.[0] ?? '';
    expect(nav).toContain('aria-label="Main navigation"');
    expect(nav).toContain(`id="${SIDEBAR_ID}"`);
    expect(html).not.toMatch(/<nav[^>]*data-collapsed/);
    expect(html).not.toMatch(/<nav[^>]*class="[^"]*(?<![\w:-])hidden/);
  });

  it('renders a collapsed sidebar collapsed already, so the page does not jump', () => {
    const html = render(true);
    expect(html).toMatch(/<button[^>]*aria-expanded="false"/);
    expect(html).toMatch(/<nav[^>]*data-collapsed="true"/);
    expect(html).toMatch(/<nav[^>]*class="[^"]*(?<![\w:-])hidden/);
  });

  // Without JavaScript the toggle cannot work (docs/adr/0046): it is not shown, and the sidebar is.
  it('hides the toggle and shows the sidebar when the browser runs no scripts', () => {
    const html = render(true);
    expect(/<button[^>]*>Menu/.exec(html)?.[0]).toContain('noscript:hidden');
    expect(/<nav[^>]*>/.exec(html)?.[0]).toContain('noscript:flex');
  });
});
