import { cn } from '@workspace/ui';
import type { ReactNode } from 'react';
import { currentUser } from '../../server/session.ts';
import { PublicFooter } from './public-footer.tsx';
import { PUBLIC_CONTENT_ID, PublicHeader } from './public-header.tsx';

/**
 * The frame of the public pages (docs/adr/0042): a header and a footer, no sidebar. Used by
 * (public)/layout.tsx and by the root not-found.tsx, which no group layout wraps.
 */
export async function PublicFrame({
  children,
  contentClassName,
}: {
  readonly children: ReactNode;
  readonly contentClassName?: string;
}): Promise<ReactNode> {
  const user = await currentUser();
  return (
    <div className="flex min-h-screen flex-col">
      <PublicHeader signedIn={user !== undefined} />
      <div
        id={PUBLIC_CONTENT_ID}
        tabIndex={-1}
        className={cn('flex-1 focus:outline-none', contentClassName)}
      >
        {children}
      </div>
      <PublicFooter />
    </div>
  );
}
