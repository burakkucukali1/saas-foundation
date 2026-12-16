import { environmentManager, QueryClient } from '@tanstack/react-query';

// TanStack Query with the App Router: a new client for every server request (no data shared between
// users), one client for the browser's whole session. Server components prefetch into their own
// client and pass the result through HydrationBoundary.

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Data prefetched on the server is not fetched again at once in the browser.
        staleTime: 60_000,
        // A 4xx answer (not a member, not allowed) does not get better by retrying.
        retry: (failureCount, error) =>
          failureCount < 2 && !(isStatusError(error) && error.status < 500),
      },
    },
  });
}

function isStatusError(error: unknown): error is { status: number } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof error.status === 'number'
  );
}

let browserClient: QueryClient | undefined;

/** The browser's client, or a new one on the server. */
export function getQueryClient(): QueryClient {
  if (environmentManager.isServer()) return makeQueryClient();
  browserClient ??= makeQueryClient();
  return browserClient;
}
