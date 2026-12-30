import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Alert,
  Button,
  CardTitle,
  Sidebar,
  SidebarContent,
  SidebarMenuButton,
  SidebarProvider,
  SidebarTrigger,
} from '../src/index.ts';

// Where the components differ from shadcn/ui's registry in their markup (docs/adr/0041).

describe('Button', () => {
  it('never submits a form by accident: its type defaults to button', () => {
    expect(renderToStaticMarkup(<Button>Save</Button>)).toContain('type="button"');
  });

  it('keeps the type it is given', () => {
    expect(renderToStaticMarkup(<Button type="submit">Save</Button>)).toContain('type="submit"');
  });

  it('puts no type on the element it renders as (asChild)', () => {
    const html = renderToStaticMarkup(
      <Button asChild>
        <a href="/fictional">Go</a>
      </Button>,
    );
    expect(html).toMatch(/^<a /);
    expect(html).not.toContain('type=');
  });
});

describe('CardTitle', () => {
  it('is a heading, so every card names a section of the page', () => {
    expect(renderToStaticMarkup(<CardTitle>Workspace</CardTitle>)).toMatch(/^<h2 /);
  });

  it('is the heading it is given inside a section of its own (asChild)', () => {
    const html = renderToStaticMarkup(
      <CardTitle asChild>
        <h3>Team plan</h3>
      </CardTitle>,
    );
    expect(html).toMatch(/^<h3 data-slot="card-title" class="[^"]*font-semibold/);
  });
});

describe('Alert', () => {
  it('is announced politely by default (role status)', () => {
    expect(renderToStaticMarkup(<Alert>Saved.</Alert>)).toContain('role="status"');
  });

  it('is announced at once when destructive (role alert)', () => {
    expect(renderToStaticMarkup(<Alert variant="destructive">Not saved.</Alert>)).toContain(
      'role="alert"',
    );
  });

  it('keeps a role the caller passes', () => {
    expect(renderToStaticMarkup(<Alert role="note">A note.</Alert>)).toContain('role="note"');
  });
});

describe('Sidebar', () => {
  const render = (open: boolean): string =>
    renderToStaticMarkup(
      <SidebarProvider open={open} onOpenChange={() => undefined}>
        <SidebarTrigger controls="side" label="Menu" />
        <Sidebar id="side" label="Sidebar" closeLabel="Close">
          <SidebarContent aria-label="Main navigation">
            <SidebarMenuButton asChild isActive tooltip="Home">
              <a href="/fictional">
                <span>Home</span>
              </a>
            </SidebarMenuButton>
          </SidebarContent>
        </Sidebar>
      </SidebarProvider>,
    );
  const aside = (html: string): string => /<aside[^>]*>/.exec(html)?.[0] ?? '';

  it('is a named landmark with a named navigation, and its button says what it opens', () => {
    const html = render(true);
    expect(aside(html)).toContain('aria-label="Sidebar"');
    expect(aside(html)).not.toContain('data-collapsible');
    expect(html).toMatch(/<nav[^>]*aria-label="Main navigation"/);
    expect(html).toMatch(/<button[^>]*aria-expanded="true"[^>]*aria-controls="side"/);
  });

  it('keeps its links and their text when it shows icons only', () => {
    const html = render(false);
    expect(aside(html)).toContain('data-collapsible="icon"');
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-controls="side"/);
    expect(html).toContain('<span>Home</span>');
  });

  // The app's Content-Security-Policy refuses them in the server's HTML (docs/adr/0051).
  it('sends no style attribute', () => {
    expect(render(true) + render(false)).not.toContain('style=');
  });

  // Without JavaScript the toggle cannot work (docs/adr/0046): it is not shown, and the sidebar is.
  it('is shown without JavaScript, and its buttons are not', () => {
    const html = render(false);
    expect(aside(html)).toContain('noscript:flex');
    const buttons = html.match(/<button[^>]*sidebar-trigger[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button).toContain('noscript:hidden');
  });
});
