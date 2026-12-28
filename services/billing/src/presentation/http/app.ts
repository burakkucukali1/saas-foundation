import { requireAuthentication, type AccessTokenVerifier } from '@workspace/auth';
import { authorizeOperations, type AccessClient } from '@workspace/authz';
import {
  buildOpenApiDocument,
  createHttpApp,
  registerOperations,
  type ReadinessCheck,
} from '@workspace/http';
import type { Logger } from '@workspace/logger';
import type { Express } from 'express';
import type { BillingUseCases } from '../../application/billing.ts';
import { fakeProviderPages, type FakeHostedPages } from './fake-provider-pages.ts';
import { billingHandlers } from './handlers.ts';
import { API_INFO, billingOperations } from './operations.ts';
import { webhookRoutes } from './webhook-routes.ts';

export interface ServiceAppOptions {
  readonly logger: Logger;
  readonly billing: BillingUseCases;
  /** The configured provider; undefined when none is (no webhook route then). */
  readonly provider?: { readonly name: string; readonly signatureHeader: string };
  /** The fake provider's hosted pages, only with the fake provider. */
  readonly fakePages?: FakeHostedPages;
  readonly verifier: AccessTokenVerifier;
  readonly access: AccessClient;
  readonly readiness: Readonly<Record<string, ReadinessCheck>>;
}

/**
 * The service's HTTP app: the common behaviour of @workspace/http plus this service's operations.
 * Deny by default: everything after the health endpoints, the provider's webhook and the fake
 * provider's pages requires an access token, and every operation runs only when the access service
 * allows the caller its permission in the tenant of the path (docs/adr/0013). An operation without
 * a permission keeps the app from starting.
 */
export function createServiceApp(options: ServiceAppOptions): Express {
  const { provider, fakePages } = options;
  return createHttpApp({
    logger: options.logger,
    readiness: options.readiness,
    rawBodyRoutes: (app) => {
      if (provider !== undefined) {
        webhookRoutes(app, { provider, billing: options.billing, logger: options.logger });
      }
      if (fakePages !== undefined) fakeProviderPages(app, fakePages);
    },
    routes: (app) => {
      app.use(requireAuthentication(options.verifier, options.logger));
      registerOperations(app, billingOperations, billingHandlers(options.billing), {
        authorize: authorizeOperations(options.access, options.logger),
      });
    },
  });
}

/** The OpenAPI document of this service; openapi.json is generated from it (pnpm openapi). */
export function openApiDocument(): Record<string, unknown> {
  return buildOpenApiDocument(API_INFO, billingOperations);
}
