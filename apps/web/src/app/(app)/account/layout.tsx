import type { ReactNode } from 'react';
import { SettingsFrame } from '../_settings/settings-frame.tsx';

// The account's settings (docs/adr/0050), for a viewer without a tenant too. Each page checks the
// session itself.
export default function AccountLayout({ children }: { readonly children: ReactNode }): ReactNode {
  return <SettingsFrame>{children}</SettingsFrame>;
}
