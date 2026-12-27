import type { DataCollection } from '@sentry/core';
import type { ErrorReportingConfig } from './config.ts';
import { scrubEvent } from './scrub.ts';

// Options shared by the Node and browser SDKs (docs/adr/0027). Errors only: no tracing (no
// tracesSampleRate; OpenTelemetry stays ours), no breadcrumbs, no client reports, and every kind of
// data collection off. SDK v11 collects everything by default, so each switch is set explicitly.
// beforeSend then rebuilds the event from an allowlist (scrub.ts).

export const NO_DATA_COLLECTION: DataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
};

export interface SharedOptions {
  readonly dsn: string;
  readonly environment: string;
  readonly release?: string;
  readonly maxBreadcrumbs: 0;
  readonly sendClientReports: false;
  readonly dataCollection: DataCollection;
  readonly initialScope: { readonly tags: { readonly service: string } };
  readonly beforeSend: typeof scrubEvent;
  readonly beforeBreadcrumb: () => null;
}

export function sharedOptions(config: ErrorReportingConfig, service: string): SharedOptions {
  return {
    dsn: config.dsn,
    environment: config.environment,
    ...(config.release === undefined ? {} : { release: config.release }),
    maxBreadcrumbs: 0,
    sendClientReports: false,
    dataCollection: NO_DATA_COLLECTION,
    initialScope: { tags: { service } },
    beforeSend: scrubEvent,
    beforeBreadcrumb: () => null,
  };
}

/** What may be attached to a reported error: the tenant and the request, nothing else. */
export interface ErrorContext {
  readonly tenantId?: string | undefined;
  readonly requestId?: string | undefined;
}

export function errorTags(context: ErrorContext): Record<string, string> {
  return {
    ...(context.tenantId === undefined ? {} : { tenant_id: context.tenantId }),
    ...(context.requestId === undefined ? {} : { request_id: context.requestId }),
  };
}
