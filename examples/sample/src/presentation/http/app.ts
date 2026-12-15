import {
  buildOpenApiDocument,
  createHttpApp,
  registerOperations,
  type ReadinessCheck,
} from '@workspace/http';
import type { Logger } from '@workspace/logger';
import type { Express } from 'express';
import type { NoteUseCases } from '../../application/notes.ts';
import { noteHandlers } from './handlers.ts';
import { API_INFO, noteOperations } from './operations.ts';

export interface ServiceAppOptions {
  readonly logger: Logger;
  readonly notes: NoteUseCases;
  readonly readiness: Readonly<Record<string, ReadinessCheck>>;
}

/** The service's HTTP app: the common behaviour of @workspace/http plus this service's operations. */
export function createServiceApp(options: ServiceAppOptions): Express {
  return createHttpApp({
    logger: options.logger,
    readiness: options.readiness,
    routes: (app) => {
      registerOperations(app, noteOperations, noteHandlers(options.notes));
    },
  });
}

/** The OpenAPI document of this service; openapi.json is generated from it (pnpm openapi). */
export function openApiDocument(): Record<string, unknown> {
  return buildOpenApiDocument(API_INFO, noteOperations);
}
