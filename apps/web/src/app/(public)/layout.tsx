import type { ReactNode } from 'react';
import { currentUser } from '../../server/session.ts';
import { PublicFooter } from '../_shell/public-footer.tsx';
import { PUBLIC_CONTENT_ID, PublicHeader } from '../_shell/public-header.tsx';

// The frame of the public pages (docs/adr/0042): a header and a footer, no sidebar.
export default async function PublicLayout({
  children,
}: {
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const user = await currentUser();
  return (
    <div className="flex min-h-screen flex-col">
      <PublicHeader signedIn={user !== undefined} />
      <div id={PUBLIC_CONTENT_ID} tabIndex={-1} className="flex-1 focus:outline-none">
        {children}
      </div>
      <PublicFooter />
    </div>
  );
}
