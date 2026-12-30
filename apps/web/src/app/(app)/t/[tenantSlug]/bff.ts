import { createApiClient } from '@workspace/web-core';

/** The browser's client for this app's own API (/api/...), which adds the user's token. */
export function bff(timeoutMs?: number): ReturnType<typeof createApiClient> {
  return createApiClient({
    baseUrl: window.location.origin,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}
