import type { ReactNode } from 'react';
import { APP_HOME } from '../../lib/navigation.ts';
import { NotFoundContent } from '../_shell/not-found-content.tsx';

// A page of the app area that calls notFound(), such as a tenant the viewer is not a member of: in
// the app's frame, with the way back to the app's home (docs/adr/0042).
export default function AppNotFound(): ReactNode {
  return <NotFoundContent home={APP_HOME} />;
}
