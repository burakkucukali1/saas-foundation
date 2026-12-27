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
import type { MemberUseCases } from '../../application/members.ts';
import type { TenantUseCases } from '../../application/tenants.ts';
import { tenantHandlers } from './handlers.ts';
import { memberHandlers } from './member-handlers.ts';
import { API_INFO, memberOperations, tenantOperations } from './operations.ts';

export interface ServiceAppOptions {
  readonly logger: Logger;
  readonly tenants: TenantUseCases;
  readonly members: MemberUseCases;
  readonly verifier: AccessTokenVerifier;
  readonly access: AccessClient;
  readonly readiness: Readonly<Record<string, ReadinessCheck>>;
}

/**
 * The service's HTTP app: the common behaviour of @workspace/http plus this service's operations.
 * Everything after the health endpoints requires an access token: deny by default. The tenant
 * operations answer from memberships; the member operations run only when the access service allows
 * the caller their permission in the tenant of the path (docs/adr/0013, 0024).
 */
export function createServiceApp(options: ServiceAppOptions): Express {
  return createHttpApp({
    logger: options.logger,
    readiness: options.readiness,
    routes: (app) => {
      app.use(requireAuthentication(options.verifier, options.logger));
      registerOperations(app, tenantOperations, tenantHandlers(options.tenants));
      registerOperations(app, memberOperations, memberHandlers(options.members, options.logger), {
        authorize: authorizeOperations(options.access, options.logger),
      });
    },
  });
}

/** The OpenAPI document of this service; openapi.json is generated from it (pnpm openapi). */
export function openApiDocument(): Record<string, unknown> {
  return buildOpenApiDocument(API_INFO, [...tenantOperations, ...memberOperations]);
}
