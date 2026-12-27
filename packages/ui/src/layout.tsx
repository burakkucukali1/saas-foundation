import type { AnchorHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn.ts';

// The frame of an app's pages: a header on top, a navigation sidebar on the left (on top on narrow
// screens), and a link that lets keyboard users skip both. The app decides what goes in them and
// when the sidebar is collapsed; these components only look the part.

/** The page header: a banner landmark, one row that wraps on narrow screens. */
export function Header({ className, ...props }: HTMLAttributes<HTMLElement>): ReactNode {
  return (
    <header
      className={cn(
        'flex flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-3 text-surface-foreground',
        className,
      )}
      {...props}
    />
  );
}

export interface SidebarProps extends HTMLAttributes<HTMLElement> {
  /** The navigation landmark's name, as screen readers announce it. */
  readonly label: string;
  /** Collapsed: not shown, and out of the tab order and the accessibility tree. */
  readonly collapsed?: boolean;
}

/** The navigation: full width above the content on narrow screens, a column beside it from `md`. */
export function Sidebar({
  label,
  collapsed = false,
  className,
  ...props
}: SidebarProps): ReactNode {
  return (
    <nav
      aria-label={label}
      hidden={collapsed}
      className={cn(
        'flex flex-col gap-1 border-b border-border bg-muted p-3 text-foreground',
        'md:w-56 md:shrink-0 md:border-r md:border-b-0',
        className,
      )}
      {...props}
    />
  );
}

/** A heading inside the sidebar, for a group of links. */
export function SidebarHeading({
  className,
  ...props
}: HTMLAttributes<HTMLHeadingElement>): ReactNode {
  return (
    <h2
      className={cn('px-3 pt-3 text-sm font-semibold text-muted-foreground', className)}
      {...props}
    />
  );
}

export interface NavLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  /** The link to the page shown now: marked for screen readers (aria-current) and by its colour. */
  readonly current?: boolean;
}

/** A link of the sidebar. */
export function NavLink({ current = false, className, ...props }: NavLinkProps): ReactNode {
  return (
    <a
      aria-current={current ? 'page' : undefined}
      className={cn(
        'rounded-md px-3 py-2 text-sm font-medium',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        current ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-surface',
        className,
      )}
      {...props}
    />
  );
}

/** "Skip to content": the first stop of the keyboard, shown only while it has the focus. */
export function SkipLink({
  className,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement>): ReactNode {
  return (
    <a
      className={cn(
        'sr-only rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground',
        'focus:not-sr-only focus:absolute focus:top-2 focus:left-2',
        className,
      )}
      {...props}
    />
  );
}
