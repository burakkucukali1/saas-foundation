'use client';

import { usePathname, useSearchParams } from 'next/navigation';

/**
 * This page's path with its query string, for a form or link that comes back to it: the language
 * switch (docs/adr/0045) and an error page's retry without JavaScript (docs/adr/0046). The query is
 * written again by `URLSearchParams` (`%20` becomes `+`); its values are unchanged. No Suspense
 * boundary: every page is rendered per request (the root layout reads `headers()`); a static page
 * would need one.
 */
export function useCurrentPath(): string {
  const pathname = usePathname();
  const query = useSearchParams().toString();
  return query === '' ? pathname : `${pathname}?${query}`;
}
