// The parts without an SDK: configuration and the event allowlist. The SDKs are in ./node and
// ./browser, so a module that needs only the configuration (the web app's proxy) loads neither.
export { ingestOrigin, isDsn, readErrorReportingConfig } from './config.ts';
export type { ErrorReportingConfig } from './config.ts';
export { errorTags, NO_DATA_COLLECTION } from './options.ts';
export type { ErrorContext } from './options.ts';
export { ALLOWED_TAGS, scrubEvent } from './scrub.ts';
