// The issuer URL of a service's configuration, shared by every service that verifies tokens.
import { z } from 'zod';

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The issuer's keys are fetched from this URL: over plain http anyone on the path could swap them
 * and forge tokens, so https is required except on this machine. Tokens carry the issuer as an exact
 * string, so a query, fragment or credentials would never match and are refused up front.
 */
export const issuerUrl = z
  .url()
  .refine(
    (value) => {
      const url = URL.parse(value);
      return (
        url !== null &&
        (url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)))
      );
    },
    { error: 'must use https (plain http only on localhost)' },
  )
  .refine(
    (value) => {
      const url = URL.parse(value);
      // `url?.search === ''` is false for an unparsable value (null), and narrows `url` after it.
      return url?.search === '' && url.hash === '' && url.username === '' && url.password === '';
    },
    { error: 'must not carry a query, fragment or credentials' },
  )
  .transform((value) => value.replace(/\/+$/, ''));

/** The Admin REST API of the issuer's realm: `<keycloak>/admin/realms/<realm>`. */
export function adminBaseUrl(issuer: string): string {
  const match = /^(.*)\/realms\/([^/]+)\/?$/.exec(issuer);
  if (match === null) throw new Error('The issuer is not the URL of a Keycloak realm.');
  return `${match[1] ?? ''}/admin/realms/${match[2] ?? ''}`;
}
