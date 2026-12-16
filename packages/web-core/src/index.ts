// Safe in server and client components alike. The client components have entry points of their
// own (./tenant-switcher, ./query-provider, ./error-fallback), so a server component imports one of
// them only when it renders it.
export {
  ApiError,
  apiPath,
  createApiClient,
  type ApiClient,
  type ApiClientOptions,
  type Problem,
  type RequestOptions,
} from './api-client.ts';
export { keyDifferences, messageKeys, negotiateLocale } from './i18n.ts';
export { getQueryClient, makeQueryClient } from './query-client.ts';
