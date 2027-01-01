'use client';

import {
  Header,
  Sidebar,
  SidebarProvider,
  SidebarTrigger,
  SkipLink,
  useSidebar,
} from '@workspace/ui';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { sidebarCookie } from '../../lib/preferences.ts';

// The frame of the signed-in app area (docs/adr/0025, 0042, 0051): the sidebar, and beside it the
// header and the content. The sidebar's state is this browser's: the toggle writes a cookie, which
// the server reads for the next page, so a page never renders open and then jumps shut. On a phone
// the sidebar is a sheet that starts closed. Without JavaScript the toggle cannot work, so it is not
// shown, and the sidebar is always open (docs/adr/0046).

export const SIDEBAR_ID = 'app-sidebar';
export const CONTENT_ID = 'content';

export interface AppShellProps {
  /** The sidebar cookie's name (preferenceCookieNames). */
  readonly sidebarCookieName: string;
  readonly initiallyCollapsed: boolean;
  readonly labels: {
    readonly skipToContent: string;
    readonly menu: string;
    readonly sidebar: string;
    readonly closeMenu: string;
  };
  /** The header's left side: where the viewer is. */
  readonly title: ReactNode;
  /** The header's right side: language, theme, and the user. */
  readonly actions: ReactNode;
  readonly sidebar: ReactNode;
  readonly children: ReactNode;
}

/** Another page closes the phone's sheet, also when the workspace select led there. */
function CloseOnNavigation(): null {
  const { setOpenMobile } = useSidebar();
  const pathname = usePathname();
  useEffect(() => {
    setOpenMobile(false);
  }, [pathname, setOpenMobile]);
  return null;
}

export function AppShell({
  sidebarCookieName,
  initiallyCollapsed,
  labels,
  title,
  actions,
  sidebar,
  children,
}: AppShellProps): ReactNode {
  const [open, setOpen] = useState(!initiallyCollapsed);
  const onOpenChange = useCallback(
    (next: boolean): void => {
      setOpen(next);
      // A preference of this browser, read by the server on the next page: no personal data.
      document.cookie = sidebarCookie(sidebarCookieName, !next);
    },
    [sidebarCookieName],
  );

  return (
    <SidebarProvider open={open} onOpenChange={onOpenChange}>
      <CloseOnNavigation />
      <SkipLink href={`#${CONTENT_ID}`}>{labels.skipToContent}</SkipLink>
      <Sidebar id={SIDEBAR_ID} label={labels.sidebar} closeLabel={labels.closeMenu}>
        {sidebar}
      </Sidebar>
      <div className="flex min-w-0 flex-1 flex-col">
        <Header className="h-14 flex-nowrap gap-2 px-3 py-0 noscript:h-auto noscript:flex-wrap noscript:py-2">
          <SidebarTrigger controls={SIDEBAR_ID} label={labels.menu} />
          <div className="mr-auto flex min-w-0 items-center gap-2">{title}</div>
          {actions}
        </Header>
        {/* The settings bring a navigation of their own: close to the sidebar, and wider (docs/adr/0062). */}
        <div
          id={CONTENT_ID}
          tabIndex={-1}
          className="flex-1 p-4 focus:outline-none md:p-8 md:has-data-[slot=settings]:pl-4"
        >
          <div className="mx-auto flex w-full max-w-lg flex-col gap-6 has-data-[slot=settings]:mx-0 has-data-[slot=settings]:max-w-xl">
            {children}
          </div>
        </div>
      </div>
    </SidebarProvider>
  );
}
