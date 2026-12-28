// A service's own identity (docs/adr/0034): a Keycloak client `<service>-service` that allows only
// the client credentials grant, so every token issued to it is the service's, never a user's.
// Operations only a service may call require it (requireCallingService); a user's token is refused
// there whatever its permissions.
import { HttpProblem } from '@workspace/http';
import type { Response } from 'express';
import { principalOf } from './middleware.ts';
import type { Principal } from './verify.ts';

const SERVICE_NAME = /^[a-z][a-z0-9]{1,29}$/;
const SERVICE_CLIENT_SUFFIX = '-service';

/** The Keycloak client of a service's own identity: `<service>-service`. */
export function serviceClientId(service: string): string {
  if (!SERVICE_NAME.test(service)) throw new Error(`Invalid service name: ${service}`);
  return `${service}${SERVICE_CLIENT_SUFFIX}`;
}

/**
 * The service whose own token this is, or undefined for any other token. Keycloak issues a client
 * credentials token to the client's service account, `service-account-<client id>`; both the
 * client and that account must match, so a user signed in through some other client never passes.
 */
export function callingService(principal: Principal): string | undefined {
  const { clientId, username } = principal;
  if (!clientId.endsWith(SERVICE_CLIENT_SUFFIX)) return undefined;
  const service = clientId.slice(0, -SERVICE_CLIENT_SUFFIX.length);
  if (!SERVICE_NAME.test(service)) return undefined;
  if (username !== `service-account-${clientId}`) return undefined;
  return service;
}

/**
 * For an operation only `service` may call: refuses (403) every other caller of a request that
 * requireAuthentication let through, a user's token included.
 */
export function requireCallingService(response: Response, service: string): void {
  if (callingService(principalOf(response)) !== service) throw new HttpProblem(403);
}
