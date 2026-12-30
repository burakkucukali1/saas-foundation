'use client';

// shadcn/ui's Sidebar (shadcn add sidebar), with the theme's tokens only (docs/adr/0041, 0051). What
// differs from the registry's file, and why:
// - Widths are classes, not CSS variables in a `style` attribute: the app's Content-Security-Policy
//   refuses style attributes in the server's HTML.
// - The app keeps the open state (`open`, `onOpenChange`) and writes its own cookie.
// - A phone gets a button of its own, chosen by CSS. shadcn/ui asks the window's width in an effect,
//   so the server's page is wrong until scripts run.
// - The collapsed look hangs on the `rail` variant (styles/globals.css), which does not apply without
//   JavaScript: there the sidebar cannot be opened again, so it stays open (docs/adr/0046).
// - The active item has an edge on its left.
// - The parts nothing uses (variants, right side, rail button, badges, sub-menus, ...) and the
//   Ctrl+B shortcut, which text editors use for bold, are left out.

import { PanelLeftIcon } from 'lucide-react';
import { Slot } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/utils.ts';
import { Button } from './button.tsx';
import { Sheet, SheetContent, SheetTitle } from './sheet.tsx';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip.tsx';

interface SidebarContextProps {
  /** Whether it shows icons only. Never in the sheet of a phone. */
  readonly collapsed: boolean;
  readonly toggle: () => void;
  readonly openMobile: boolean;
  readonly setOpenMobile: (open: boolean) => void;
  /** The button that opens the sheet: the focus returns to it. */
  readonly mobileTrigger: React.RefObject<HTMLButtonElement | null>;
}

const SidebarContext = React.createContext<SidebarContextProps | null>(null);

function useSidebar(): SidebarContextProps {
  const context = React.useContext(SidebarContext);
  if (context === null) throw new Error('useSidebar must be used within a SidebarProvider.');
  return context;
}

/** The page: the sidebar beside its content, above it on a phone without JavaScript. */
function SidebarProvider({
  open,
  onOpenChange,
  className,
  ...props
}: React.ComponentProps<'div'> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): React.ReactNode {
  const [openMobile, setOpenMobile] = React.useState(false);
  const mobileTrigger = React.useRef<HTMLButtonElement>(null);
  const context = React.useMemo<SidebarContextProps>(
    () => ({
      collapsed: !open,
      toggle: () => {
        onOpenChange(!open);
      },
      openMobile,
      setOpenMobile,
      mobileTrigger,
    }),
    [open, onOpenChange, openMobile],
  );
  return (
    <SidebarContext value={context}>
      <TooltipProvider>
        <div
          data-slot="sidebar-wrapper"
          className={cn('flex min-h-svh w-full flex-col md:flex-row', className)}
          {...props}
        />
      </TooltipProvider>
    </SidebarContext>
  );
}

/**
 * The sidebar: a column from `md`, icons only when collapsed; on a phone a sheet over the page. Its
 * children render twice while the sheet is open, so they hold no state and no fixed ids. Following a
 * link in the sheet closes it, also one to a place on the same page.
 */
function Sidebar({
  id,
  label,
  closeLabel,
  className,
  children,
}: {
  readonly id: string;
  /** The landmark's name, and the sheet's. */
  readonly label: string;
  readonly closeLabel: string;
  readonly className?: string;
  readonly children: React.ReactNode;
}): React.ReactNode {
  const context = useSidebar();
  const { collapsed, openMobile, setOpenMobile, mobileTrigger } = context;
  const column = React.useRef<HTMLElement>(null);
  const inSheet = React.useMemo(() => ({ ...context, collapsed: false }), [context]);

  // A window made wide shows the column: the sheet would lock the page behind it.
  React.useEffect(() => {
    if (!openMobile) return undefined;
    const onResize = (): void => {
      if ((column.current?.getClientRects().length ?? 0) > 0) setOpenMobile(false);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
    };
  }, [openMobile, setOpenMobile]);

  return (
    <>
      <aside
        ref={column}
        id={id}
        aria-label={label}
        data-slot="sidebar"
        data-collapsible={collapsed ? 'icon' : undefined}
        className={cn(
          'sticky top-0 hidden h-svh w-64 shrink-0 flex-col border-r bg-card text-card-foreground transition-all duration-200 md:flex rail:w-14',
          'noscript:flex max-md:noscript:static max-md:noscript:h-auto max-md:noscript:w-full max-md:noscript:border-b',
          className,
        )}
      >
        {children}
      </aside>
      <Sheet open={openMobile} onOpenChange={setOpenMobile}>
        <SheetContent
          aria-describedby={undefined}
          closeLabel={closeLabel}
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest('a') !== null) {
              setOpenMobile(false);
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            mobileTrigger.current?.focus({ preventScroll: true });
          }}
        >
          <SheetTitle className="sr-only">{label}</SheetTitle>
          <SidebarContext value={inSheet}>{children}</SidebarContext>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** The two buttons that open and close it, one shown at a time: of the column, and of the sheet. */
function SidebarTrigger({
  controls,
  label,
}: {
  /** The sidebar's id. */
  readonly controls: string;
  readonly label: string;
}): React.ReactNode {
  const { collapsed, toggle, openMobile, setOpenMobile, mobileTrigger } = useSidebar();
  return (
    <>
      <Button
        data-slot="sidebar-trigger"
        variant="ghost"
        size="icon-sm"
        aria-expanded={!collapsed}
        aria-controls={controls}
        className="hidden md:inline-flex noscript:hidden"
        onClick={toggle}
      >
        <PanelLeftIcon aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </Button>
      <Button
        ref={mobileTrigger}
        data-slot="sidebar-trigger"
        variant="ghost"
        size="icon-sm"
        aria-expanded={openMobile}
        aria-haspopup="dialog"
        className="md:hidden noscript:hidden"
        onClick={() => {
          setOpenMobile(true);
        }}
      >
        <PanelLeftIcon aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </Button>
    </>
  );
}

function SidebarHeader({ className, ...props }: React.ComponentProps<'div'>): React.ReactNode {
  return (
    <div
      data-slot="sidebar-header"
      className={cn('flex flex-col gap-2 p-2', className)}
      {...props}
    />
  );
}

/** What scrolls when the window is low: the groups of links. */
function SidebarContent({ className, ...props }: React.ComponentProps<'nav'>): React.ReactNode {
  return (
    <nav
      data-slot="sidebar-content"
      className={cn('flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2', className)}
      {...props}
    />
  );
}

function SidebarFooter({ className, ...props }: React.ComponentProps<'div'>): React.ReactNode {
  return (
    <div
      data-slot="sidebar-footer"
      className={cn('flex flex-col gap-1 border-t p-2', className)}
      {...props}
    />
  );
}

function SidebarGroup({ className, ...props }: React.ComponentProps<'section'>): React.ReactNode {
  return (
    <section
      data-slot="sidebar-group"
      className={cn('flex w-full min-w-0 flex-col', className)}
      {...props}
    />
  );
}

/** A group's heading; without its text, but still read out, when only icons show. */
function SidebarGroupLabel({ className, ...props }: React.ComponentProps<'h2'>): React.ReactNode {
  return (
    <h2
      data-slot="sidebar-group-label"
      className={cn(
        'flex h-8 shrink-0 items-center px-2 text-xs font-medium text-muted-foreground rail:sr-only',
        className,
      )}
      {...props}
    />
  );
}

function SidebarMenu({ className, ...props }: React.ComponentProps<'ul'>): React.ReactNode {
  return (
    <ul
      data-slot="sidebar-menu"
      className={cn('flex w-full min-w-0 flex-col gap-1', className)}
      {...props}
    />
  );
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<'li'>): React.ReactNode {
  return <li data-slot="sidebar-menu-item" className={cn('min-w-0', className)} {...props} />;
}

/**
 * A link or button of the sidebar: an icon, then a `<span>` with its text, which only screen readers
 * and the tooltip have while the sidebar is collapsed.
 */
function SidebarMenuButton({
  asChild = false,
  isActive = false,
  size = 'default',
  tooltip,
  className,
  type,
  ...props
}: React.ComponentProps<'button'> & {
  asChild?: boolean;
  isActive?: boolean;
  size?: 'default' | 'lg';
  /** Its text again, shown beside the icon while the sidebar is collapsed. */
  tooltip: string;
}): React.ReactNode {
  const Comp = asChild ? Slot.Root : 'button';
  const { collapsed } = useSidebar();
  // Closed, not hidden, while the text shows: an open one would take the Escape meant for the sheet.
  const [hinted, setHinted] = React.useState(false);
  return (
    <Tooltip open={collapsed && hinted} onOpenChange={setHinted}>
      <TooltipTrigger asChild>
        <Comp
          data-slot="sidebar-menu-button"
          data-active={isActive}
          type={asChild ? type : (type ?? 'button')}
          className={cn(
            'flex h-9 w-full items-center gap-2 overflow-hidden rounded-md rounded-l-none border-l-2 border-transparent px-2 text-left text-sm ring-ring outline-hidden transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 data-[active=true]:border-primary data-[active=true]:bg-accent data-[active=true]:font-medium data-[active=true]:text-accent-foreground rail:justify-center rail:px-0 [&>span:last-child]:min-w-0 [&>span:last-child]:truncate rail:[&>span:last-child]:sr-only [&>svg]:size-4 [&>svg]:shrink-0',
            size === 'lg' && 'h-12',
            className,
          )}
          {...props}
        />
      </TooltipTrigger>
      <TooltipContent side="right">{tooltip}</TooltipContent>
    </Tooltip>
  );
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
};
