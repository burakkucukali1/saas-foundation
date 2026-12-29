import './globals.css';
import { QueryProvider } from '@workspace/web-core/query-provider';
import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { BrowserErrorReporting } from './_shell/browser-error-reporting.tsx';
import { browserErrorReportingConfig } from './_shell/error-reporting-config.ts';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('app');
  return { title: t('title') };
}

// The document of every page. The frame comes from the route group's layout (docs/adr/0042): the
// public pages' header in (public)/layout.tsx, the signed-in app's header and sidebar in
// (app)/layout.tsx.
export default async function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const locale = await getLocale();
  const errorReporting = browserErrorReportingConfig();
  return (
    <html lang={locale}>
      <body className="min-h-screen bg-background font-sans text-base text-foreground">
        {errorReporting === undefined ? null : <BrowserErrorReporting config={errorReporting} />}
        <NextIntlClientProvider>
          <QueryProvider>{children}</QueryProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
