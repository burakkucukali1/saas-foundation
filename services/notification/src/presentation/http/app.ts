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
import type { InvitationEmails } from '../../application/invitation-emails.ts';
import type { NotificationUseCases } from '../../application/notifications.ts';
import type { WelcomeEmails } from '../../application/welcome-emails.ts';
import { notificationHandlers } from './handlers.ts';
import { API_INFO, notificationOperations, serviceOperations } from './operations.ts';
import { serviceHandlers } from './service-handlers.ts';

export interface ServiceAppOptions {
  readonly logger: Logger;
  readonly notifications: NotificationUseCases;
  readonly invitationEmails: InvitationEmails;
  readonly welcomeEmails: WelcomeEmails;
  readonly verifier: AccessTokenVerifier;
  readonly access: AccessClient;
  readonly readiness: Readonly<Record<string, ReadinessCheck>>;
}

/**
 * The service's HTTP app: the common behaviour of @workspace/http plus this service's operations.
 * Deny by default: everything after the health endpoints requires an access token, and every
 * operation runs only when the access service allows the caller its permission in the tenant of the
 * path (docs/adr/0013). An operation without a permission keeps the app from starting. The
 * service operations are the exception: only the tenancy service's own identity may call them, which
 * their handlers check (docs/adr/0034).
 */
export function createServiceApp(options: ServiceAppOptions): Express {
  return createHttpApp({
    logger: options.logger,
    readiness: options.readiness,
    routes: (app) => {
      app.use(requireAuthentication(options.verifier, options.logger));
      registerOperations(app, notificationOperations, notificationHandlers(options.notifications), {
        authorize: authorizeOperations(options.access, options.logger),
      });
      registerOperations(
        app,
        serviceOperations,
        serviceHandlers(
          { invitations: options.invitationEmails, welcomes: options.welcomeEmails },
          options.logger,
        ),
      );
    },
  });
}

/** The OpenAPI document of this service; openapi.json is generated from it (pnpm openapi). */
export function openApiDocument(): Record<string, unknown> {
  return buildOpenApiDocument(API_INFO, [...notificationOperations, ...serviceOperations]);
}
