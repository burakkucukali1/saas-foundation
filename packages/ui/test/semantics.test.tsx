import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Alert, Button, CardTitle, Sidebar } from '../src/index.ts';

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
  const nav = (html: string): string => /<nav[^>]*>/.exec(html)?.[0] ?? '';

  it('is a named navigation, shown unless collapsed', () => {
    const open = nav(renderToStaticMarkup(<Sidebar label="Main navigation" />));
    expect(open).toContain('aria-label="Main navigation"');
    expect(open).not.toMatch(/(?<![\w:-])hidden/);
  });

  // A class, not the attribute (docs/adr/0046): Tailwind hides `[hidden]` with `!important`, so an
  // app could not show it again under a variant.
  it('collapses with the hidden class, which a class under a variant can still override', () => {
    const collapsed = nav(
      renderToStaticMarkup(<Sidebar label="Main navigation" collapsed className="noscript:flex" />),
    );
    expect(collapsed).toMatch(/class="[^"]*(?<![\w:-])hidden(?![\w-])/);
    expect(collapsed).toContain('noscript:flex');
    expect(collapsed).toContain('data-collapsed="true"');
    expect(collapsed).not.toMatch(/\shidden=/);
  });
});
