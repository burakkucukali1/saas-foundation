// The frame of an app's pages (docs/adr/0025), composed from shadcn/ui's components where shadcn/ui
// has none of its own (docs/adr/0041): a header, and the link that lets keyboard users skip it and
// the sidebar (sidebar.tsx, shadcn/ui's own).
import type * as React from 'react';
import { cn } from '../lib/utils.ts';
import { buttonVariants } from './button.tsx';

/** The page header: a banner landmark, one row that wraps on narrow screens. */
function Header({ className, ...props }: React.ComponentProps<'header'>): React.ReactNode {
  return (
    <header
      data-slot="header"
      className={cn(
        'flex flex-wrap items-center gap-3 border-b bg-card px-4 py-3 text-card-foreground',
        className,
      )}
      {...props}
    />
  );
}

/** "Skip to content": the first stop of the keyboard, shown only while it has the focus. */
function SkipLink({ className, ...props }: React.ComponentProps<'a'>): React.ReactNode {
  return (
    <a
      data-slot="skip-link"
      className={cn(
        buttonVariants({ size: 'sm' }),
        'sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2',
        className,
      )}
      {...props}
    />
  );
}

export { Header, SkipLink };
