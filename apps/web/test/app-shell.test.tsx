import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// The frame's first render (docs/adr/0025, 0051), as the server sends it: what screen readers and the
// keyboard get before any script runs. Toggling and remembering the state are covered in
// e2e/shell.spec.ts, the sidebar's own markup in packages/ui.

vi.mock('next/navigation', () => ({ usePathname: () => '/app' }));
const { AppShell, CONTENT_ID, SIDEBAR_ID } = await import('../src/app/_shell/app-shell.tsx');

function render(initiallyCollapsed: boolean): string {
  return renderToStaticMarkup(
    <AppShell
      sidebarCookieName="__Host-north-star-sidebar"
      initiallyCollapsed={initiallyCollapsed}
      labels={{
        skipToContent: 'Skip to content',
        menu: 'Menu',
        sidebar: 'Sidebar',
        closeMenu: 'Close menu',
      }}
      title="Overview"
      actions={<span>actions</span>}
      sidebar={<a href="/">Home</a>}
    >
      <main>Page</main>
    </AppShell>,
  );
}

describe('the app shell', () => {
  it('starts with a link that skips the sidebar and the header', () => {
    const html = render(false);
    const skip = html.indexOf(`href="#${CONTENT_ID}"`);
    expect(skip).toBeGreaterThan(-1);
    expect(skip).toBeLessThan(html.indexOf('<aside'));
    expect(skip).toBeLessThan(html.indexOf('<header'));
    expect(html).toContain(`id="${CONTENT_ID}" tabindex="-1"`);
  });

  it('has a button that says which sidebar it opens, and whether it is open', () => {
    const html = render(false);
    expect(html).toMatch(
      new RegExp(`<button[^>]*aria-expanded="true"[^>]*aria-controls="${SIDEBAR_ID}"`),
    );
    expect(html).toMatch(new RegExp(`<aside[^>]*id="${SIDEBAR_ID}"[^>]*aria-label="Sidebar"`));
    expect(html).not.toContain('data-collapsible');
  });

  it('renders a collapsed sidebar collapsed already, so the page does not jump', () => {
    const html = render(true);
    expect(html).toMatch(
      new RegExp(`<button[^>]*aria-expanded="false"[^>]*aria-controls="${SIDEBAR_ID}"`),
    );
    expect(html).toMatch(/<aside[^>]*data-collapsible="icon"/);
  });
});
