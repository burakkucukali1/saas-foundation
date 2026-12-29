'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';
import type { ComponentProps, ReactNode } from 'react';

/**
 * next-themes' provider, as shadcn/ui's dark mode guide for Next.js wraps it (docs/adr/0043). The
 * root layout gives it the request's CSP nonce: its inline script sets the `dark` class on <html>
 * before the page paints, so there is no flash of the wrong mode.
 */
export function ThemeProvider({
  children,
  ...props
}: ComponentProps<typeof NextThemesProvider>): ReactNode {
  return <NextThemesProvider {...props}>{children}</NextThemesProvider>;
}
