// The part without an SDK: the configuration. The SDKs are in ./node and ./browser, so a module
// that needs only the configuration (the web app's proxy and layout) loads neither.
export { ingestOrigin, readErrorReportingConfig } from './config.ts';
export type { ErrorReportingConfig } from './config.ts';
