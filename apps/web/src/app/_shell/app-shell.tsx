'use client';

import { Button, Header, Sidebar, SkipLink } from '@workspace/ui';
import { useState, type ReactNode } from 'react';
import { sidebarCookie } from '../../lib/preferences.ts';

// The frame of the signed-in app area (docs/adr/0025, 0042): the header, the sidebar and the content. The sidebar's
// state is this browser's: the toggle writes a cookie, which the server reads for the next page,
// so a page never renders open and then jumps shut. Without JavaScript the toggle cannot work, so
// it is not shown, and the sidebar is always open (`noscript:`, docs/adr/0046).

export const SIDEBAR_ID = 'app-sidebar';
export const CONTENT_ID = 'content';

export interface AppShellProps {
  /** The sidebar cookie's name (preferenceCookieNames). */
  readonly sidebarCookieName: string;
  readonly initiallyCollapsed: boolean;
  readonly labels: {
    readonly skipToContent: string;
    readonly menu: string;
    readonly navigation: string;
  };
  /** The app's name, left in the header. */
  readonly title: ReactNode;
  /** The header's right side: language, and signing in or out. */
  readonly actions: ReactNode;
  readonly navigation: ReactNode;
  readonly children: ReactNode;
}

export function AppShell({
  sidebarCookieName,
  initiallyCollapsed,
  labels,
  title,
  actions,
  navigation,
  children,
}: AppShellProps): ReactNode {
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);

  function toggle(): void {
    const next = !collapsed;
    setCollapsed(next);
    // A preference of this browser, read by the server on the next page: no personal data.
    document.cookie = sidebarCookie(sidebarCookieName, next);
  }

  return (
    <div className="flex min-h-screen flex-col">
      <SkipLink href={`#${CONTENT_ID}`}>{labels.skipToContent}</SkipLink>
      <Header>
        <Button
          variant="outline"
          size="sm"
          aria-expanded={!collapsed}
          aria-controls={SIDEBAR_ID}
          onClick={toggle}
          className="noscript:hidden"
        >
          {labels.menu}
        </Button>
        <div className="mr-auto font-semibold">{title}</div>
        {actions}
      </Header>
      <div className="flex flex-1 flex-col md:flex-row">
        <Sidebar
          id={SIDEBAR_ID}
          label={labels.navigation}
          collapsed={collapsed}
          className="noscript:flex"
        >
          {navigation}
        </Sidebar>
        <div id={CONTENT_ID} tabIndex={-1} className="flex-1 p-4 focus:outline-none md:p-8">
          <div className="mx-auto flex w-full max-w-lg flex-col gap-6">{children}</div>
        </div>
      </div>
    </div>
  );
}
