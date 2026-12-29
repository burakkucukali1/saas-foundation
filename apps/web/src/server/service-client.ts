import 'server-only';
import { createApiClient, type ApiClient } from '@workspace/web-core';
import { currentAccessToken } from './access-token.ts';
import { webRuntime } from './runtime.ts';

// The backend-for-frontend's calls with the user's token: to the services, and to Keycloak's Account
// API. Pages and layouts cannot import this module (.dependency-cruiser.mjs: pages-get-no-tokens).

type Service =
  | 'tenancy'
  | 'access'
  | 'entitlement'
  | 'audit'
  | 'notification'
  | 'billing'
  /** Keycloak, below the realm's address (docs/adr/0050). */
  | 'identity';

export async function client(service: Service, timeoutMs?: number): Promise<ApiClient> {
  const { config } = await webRuntime();
  const baseUrl = {
    tenancy: config.tenancyUrl,
    access: config.accessUrl,
    entitlement: config.entitlementUrl,
    audit: config.auditUrl,
    notification: config.notificationUrl,
    billing: config.billingUrl,
    identity: config.issuer,
  }[service];
  return createApiClient({
    baseUrl,
    headers: async () => ({ authorization: `Bearer ${await currentAccessToken()}` }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}
