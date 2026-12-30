import './globals.css';
import { QueryProvider } from '@workspace/web-core/query-provider';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { ThemeProvider } from 'next-themes';
import type { ReactNode } from 'react';
import { requestNonce } from '../lib/request-nonce.ts';
import { AppToaster } from './_shell/app-toaster.tsx';
import { BrowserErrorReporting } from './_shell/browser-error-reporting.tsx';
import { browserErrorReportingConfig } from './_shell/error-reporting-config.ts';
import { StyleNonce } from './_shell/style-nonce.tsx';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('app');
  return { title: t('title') };
}

// The document of every page. The frame comes from the route group's layout (docs/adr/0042): the
// public pages' header in (public)/layout.tsx, the signed-in app's header and sidebar in
// (app)/layout.tsx.
//
// Light, dark or the system's mode (docs/adr/0043), as shadcn/ui's guide for Next.js sets it up,
// with next-themes' provider used directly (the package is a client module already, so the guide's
// wrapper would only pass props on): it puts the `dark` class on <html> before the page paints,
// which React did not render, hence `suppressHydrationWarning` (for the <html> element only). Its
// inline script carries the request's CSP nonce, which the proxy passes in `x-nonce`.
export default async function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const locale = await getLocale();
  const nonce = requestNonce((await headers()).get('x-nonce'));
  const errorReporting = browserErrorReportingConfig();
  return (
    <html lang={locale} suppressHydrationWarning>
      <body className="min-h-screen bg-background font-sans text-base text-foreground">
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
          {...(nonce === undefined ? {} : { nonce })}
        >
          {errorReporting === undefined ? null : <BrowserErrorReporting config={errorReporting} />}
          {nonce === undefined ? null : <StyleNonce nonce={nonce} />}
          <NextIntlClientProvider>
            <QueryProvider>{children}</QueryProvider>
            <AppToaster />
          </NextIntlClientProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
