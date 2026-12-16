import { requireAuthentication, type AccessTokenVerifier } from '@workspace/auth';
import {
  buildOpenApiDocument,
  createHttpApp,
  registerOperations,
  type ReadinessCheck,
} from '@workspace/http';
import type { Logger } from '@workspace/logger';
import type { Express } from 'express';
import type { AccessUseCases } from '../../application/access.ts';
import { accessHandlers } from './handlers.ts';
import { accessOperations, API_INFO } from './operations.ts';

export interface ServiceAppOptions {
  readonly logger: Logger;
  readonly access: AccessUseCases;
  readonly verifier: AccessTokenVerifier;
  readonly readiness: Readonly<Record<string, ReadinessCheck>>;
}

/**
 * The service's HTTP app: the common behaviour of @workspace/http plus this service's operations.
 * Everything after the health endpoints requires an access token: deny by default.
 */
export function createServiceApp(options: ServiceAppOptions): Express {
  return createHttpApp({
    logger: options.logger,
    readiness: options.readiness,
    routes: (app) => {
      app.use(requireAuthentication(options.verifier, options.logger));
      registerOperations(app, accessOperations, accessHandlers(options.access));
    },
  });
}

/** The OpenAPI document of this service; openapi.json is generated from it (pnpm openapi). */
export function openApiDocument(): Record<string, unknown> {
  return buildOpenApiDocument(API_INFO, accessOperations);
}
