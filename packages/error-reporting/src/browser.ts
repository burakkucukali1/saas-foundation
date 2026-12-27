import * as Sentry from '@sentry/browser';
import type { ErrorReportingConfig } from './config.ts';
import { sharedOptions } from './options.ts';

// Error reporting in the browser (docs/adr/0027): uncaught errors and unhandled rejections of the
// web app's pages. The server renders the configuration into the page (no build-time variable), and
// leaves it out when SENTRY_DSN is not set: then this is never called.

let started = false;

export function startBrowserErrorReporting(config: ErrorReportingConfig, service: string): void {
  if (started) return;
  Sentry.init({
    ...sharedOptions(config, service),
    defaultIntegrations: false,
    integrations: [
      Sentry.globalHandlersIntegration({ onerror: true, onunhandledrejection: true }),
      Sentry.linkedErrorsIntegration(),
    ],
  });
  started = true;
}
