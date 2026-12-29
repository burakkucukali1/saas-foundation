import './globals.css';
import { QueryProvider } from '@workspace/web-core/query-provider';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { BrowserErrorReporting } from './_shell/browser-error-reporting.tsx';
import { browserErrorReportingConfig } from './_shell/error-reporting-config.ts';
import { ThemeProvider } from './_shell/theme-provider.tsx';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('app');
  return { title: t('title') };
}

// The document of every page. The frame comes from the route group's layout (docs/adr/0042): the
// public pages' header in (public)/layout.tsx, the signed-in app's header and sidebar in
// (app)/layout.tsx.
//
// Light, dark or the system's mode (docs/adr/0043), as shadcn/ui's guide for Next.js sets it up:
// next-themes puts the `dark` class on <html> before the page paints, which React did not render,
// hence `suppressHydrationWarning` (it applies to the <html> element only). Its inline script
// carries the request's CSP nonce, which the proxy passes in `x-nonce`.
export default async function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const locale = await getLocale();
  const nonce = (await headers()).get('x-nonce');
  const errorReporting = browserErrorReportingConfig();
  return (
    <html lang={locale} suppressHydrationWarning>
      <body className="min-h-screen bg-background font-sans text-base text-foreground">
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
          {...(nonce === null ? {} : { nonce })}
        >
          {errorReporting === undefined ? null : <BrowserErrorReporting config={errorReporting} />}
          <NextIntlClientProvider>
            <QueryProvider>{children}</QueryProvider>
          </NextIntlClientProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
