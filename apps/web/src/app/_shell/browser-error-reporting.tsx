'use client';

import type { ErrorReportingConfig } from '@workspace/error-reporting';
import { useEffect } from 'react';

/**
 * Starts error reporting in the browser (docs/adr/0027). The layout renders it only when SENTRY_DSN
 * is set, and the SDK is loaded only then: without a DSN the page loads none of it.
 */
export function BrowserErrorReporting({ config }: { readonly config: ErrorReportingConfig }): null {
  useEffect(() => {
    void import('@workspace/error-reporting/browser').then(({ startBrowserErrorReporting }) => {
      startBrowserErrorReporting(config, 'web-browser');
    });
  }, [config]);
  return null;
}
