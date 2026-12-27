// The access service's URL in a service's configuration (ACCESS_URL).
import { z } from 'zod';

/**
 * Requests to it carry the caller's access token. Plain http is accepted for one private network
 * (docs/adr/0013); anywhere else use https. Decision paths are appended to it, so a query, fragment
 * or credentials are refused.
 */
export const accessUrl = z
  .url({ protocol: /^https?$/ })
  .refine(
    (value) => {
      const url = URL.parse(value);
      // `url?.search === ''` is false for an unparsable value (null), and narrows `url` after it.
      return url?.search === '' && url.hash === '' && url.username === '' && url.password === '';
    },
    { error: 'must not carry a query, fragment or credentials' },
  )
  .transform((value) => value.replace(/\/+$/, ''));
