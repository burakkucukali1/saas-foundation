import type { ReactNode } from 'react';
import { NotFoundContent } from './_shell/not-found-content.tsx';
import { PublicFrame } from './_shell/public-frame.tsx';

// An address that matches no page: a public page, in the public frame (docs/adr/0042). A tenant
// page's notFound() is (app)/not-found.tsx, in the app's frame.
export default function NotFound(): ReactNode {
  return (
    <PublicFrame contentClassName="mx-auto w-full max-w-lg px-4 py-12">
      <NotFoundContent home="/" />
    </PublicFrame>
  );
}
