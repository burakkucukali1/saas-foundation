import type { ReactNode } from 'react';
import { currentUser } from '../server/session.ts';
import { NotFoundContent } from './_shell/not-found-content.tsx';
import { PublicFooter } from './_shell/public-footer.tsx';
import { PUBLIC_CONTENT_ID, PublicHeader } from './_shell/public-header.tsx';

// An address that matches no page: a public page, in the public frame (docs/adr/0042). A tenant
// page's notFound() is (app)/not-found.tsx, in the app's frame.
export default async function NotFound(): Promise<ReactNode> {
  const user = await currentUser();
  return (
    <div className="flex min-h-screen flex-col">
      <PublicHeader signedIn={user !== undefined} />
      <div
        id={PUBLIC_CONTENT_ID}
        tabIndex={-1}
        className="mx-auto w-full max-w-lg flex-1 px-4 py-12 focus:outline-none"
      >
        <NotFoundContent home="/" />
      </div>
      <PublicFooter />
    </div>
  );
}
