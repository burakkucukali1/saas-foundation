import {
  callingServiceGuard,
  requireAuthentication,
  type AccessTokenVerifier,
} from '@workspace/auth';
import { OPERATOR_SERVICE } from '@workspace/contracts';
import { authorizeOperations, type AccessClient } from '@workspace/authz';
import {
  buildOpenApiDocument,
  createHttpApp,
  registerOperations,
  type ReadinessCheck,
} from '@workspace/http';
import type { Logger } from '@workspace/logger';
import type { Express } from 'express';
import type { EntitlementUseCases } from '../../application/entitlements.ts';
import { entitlementHandlers, serviceHandlers } from './handlers.ts';
import {
  API_INFO,
  entitlementOperations,
  operatorOperations,
  serviceOperations,
} from './operations.ts';
import { operatorHandlers } from './operator-handlers.ts';

export interface ServiceAppOptions {
  readonly logger: Logger;
  readonly entitlements: EntitlementUseCases;
  readonly verifier: AccessTokenVerifier;
  readonly access: AccessClient;
  readonly readiness: Readonly<Record<string, ReadinessCheck>>;
}

/**
 * The service's HTTP app: the common behaviour of @workspace/http plus this service's operations.
 * Deny by default: everything after the health endpoints requires an access token, and every
 * operation runs only when the access service allows the caller its permission in the tenant of the
 * path (docs/adr/0013). An operation without a permission keeps the app from starting. The others
 * are registered apart: recording usage needs the identity of the service that measures it
 * (docs/adr/0068), and the operator's operations the operator's own client (docs/adr/0038).
 */
export function createServiceApp(options: ServiceAppOptions): Express {
  return createHttpApp({
    logger: options.logger,
    readiness: options.readiness,
    routes: (app) => {
      app.use(requireAuthentication(options.verifier, options.logger));
      registerOperations(app, entitlementOperations, entitlementHandlers(options.entitlements), {
        authorize: authorizeOperations(options.access, options.logger),
      });
      registerOperations(app, serviceOperations, serviceHandlers(options.entitlements));
      // The whole group answers the operator's own client only (docs/adr/0038).
      registerOperations(app, operatorOperations, operatorHandlers(options.entitlements), {
        authorize: callingServiceGuard(OPERATOR_SERVICE),
      });
    },
  });
}

/** The OpenAPI document of this service; openapi.json is generated from it (pnpm openapi). */
export function openApiDocument(): Record<string, unknown> {
  return buildOpenApiDocument(API_INFO, [
    ...entitlementOperations,
    ...serviceOperations,
    ...operatorOperations,
  ]);
}
