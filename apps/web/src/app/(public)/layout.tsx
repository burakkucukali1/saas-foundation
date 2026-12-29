import type { ReactNode } from 'react';
import { PublicFrame } from '../_shell/public-frame.tsx';

// The frame of the public pages (docs/adr/0042): a header and a footer, no sidebar.
export default function PublicLayout({ children }: { readonly children: ReactNode }): ReactNode {
  return <PublicFrame>{children}</PublicFrame>;
}
