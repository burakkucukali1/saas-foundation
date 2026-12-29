// The frame of an app's pages (docs/adr/0025), composed from shadcn/ui's components where shadcn/ui
// has none of its own (docs/adr/0041): a header, a navigation column, its links and the link that
// lets keyboard users skip both. The app decides what goes in them and when the column is
// collapsed; these components only look the part.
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

export interface SidebarProps extends React.ComponentProps<'nav'> {
  /** The navigation landmark's name, as screen readers announce it. */
  readonly label: string;
  /**
   * Collapsed: not shown (`display: none`), so out of the tab order and the accessibility tree. A
   * class, not the `hidden` attribute, so the app's `className` can still show it (Tailwind's base
   * styles hide `[hidden]` with `!important`).
   */
  readonly collapsed?: boolean;
  /**
   * Extra classes. A display class that should change the collapsed state goes under a variant
   * (`noscript:flex`): a plain `flex` or `block` would replace `hidden` and leave a sidebar shown
   * that its toggle calls collapsed.
   */
  readonly className?: string;
}

/** The navigation: full width above the content on narrow screens, a column beside it from `md`. */
function Sidebar({ label, collapsed = false, className, ...props }: SidebarProps): React.ReactNode {
  return (
    <nav
      data-slot="sidebar"
      data-collapsed={collapsed ? 'true' : undefined}
      aria-label={label}
      className={cn(
        'flex flex-col gap-1 border-b bg-muted p-3 text-foreground',
        'md:w-56 md:shrink-0 md:border-r md:border-b-0',
        collapsed && 'hidden',
        className,
      )}
      {...props}
    />
  );
}

/** A heading inside the sidebar, for a group of links. */
function SidebarHeading({ className, ...props }: React.ComponentProps<'h2'>): React.ReactNode {
  return (
    <h2
      data-slot="sidebar-heading"
      className={cn('px-3 pt-3 text-sm font-semibold text-muted-foreground', className)}
      {...props}
    />
  );
}

export interface NavLinkProps extends React.ComponentProps<'a'> {
  /** The link to the page shown now: marked for screen readers (aria-current) and by its colour. */
  readonly current?: boolean;
}

/** A link of the sidebar: a shadcn/ui ghost button, the current one a default one. */
function NavLink({ current = false, className, ...props }: NavLinkProps): React.ReactNode {
  return (
    <a
      data-slot="nav-link"
      aria-current={current ? 'page' : undefined}
      className={cn(
        buttonVariants({ variant: current ? 'default' : 'ghost', size: 'sm' }),
        'justify-start',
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

export { Header, NavLink, Sidebar, SidebarHeading, SkipLink };
