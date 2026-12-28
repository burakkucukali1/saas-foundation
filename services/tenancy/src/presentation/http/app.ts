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
import type { InvitationUseCases } from '../../application/invitations.ts';
import type { MemberUseCases } from '../../application/members.ts';
import type { OperatorUseCases } from '../../application/operator.ts';
import type { SelfServiceUseCases } from '../../application/self-service.ts';
import type { TenantUseCases } from '../../application/tenants.ts';
import { tenantHandlers } from './handlers.ts';
import { acceptHandlers, invitationHandlers } from './invitation-handlers.ts';
import { memberHandlers } from './member-handlers.ts';
import {
  acceptOperations,
  API_INFO,
  invitationOperations,
  memberOperations,
  operatorOperations,
  selfServiceOperations,
  tenantOperations,
} from './operations.ts';
import { operatorHandlers } from './operator-handlers.ts';
import { selfServiceHandlers } from './self-service-handlers.ts';

export interface ServiceAppOptions {
  readonly logger: Logger;
  readonly tenants: TenantUseCases;
  readonly members: MemberUseCases;
  readonly invitations: InvitationUseCases;
  readonly operator: OperatorUseCases;
  readonly selfService: SelfServiceUseCases;
  readonly verifier: AccessTokenVerifier;
  readonly access: AccessClient;
  readonly readiness: Readonly<Record<string, ReadinessCheck>>;
}

/**
 * The service's HTTP app: the common behaviour of @workspace/http plus this service's operations.
 * Everything after the health endpoints requires an access token: deny by default. The tenant
 * operations answer from memberships; the member and invitation operations run only when the access
 * service allows the caller their permission in the tenant of the path (docs/adr/0013, 0024).
 * Accepting an invitation needs no permission: its link's token is the right (docs/adr/0035), and
 * neither does making a tenant for yourself, which its own rules guard (docs/adr/0039). The
 * operator's reads need the operator's own client (docs/adr/0038).
 */
export function createServiceApp(options: ServiceAppOptions): Express {
  return createHttpApp({
    logger: options.logger,
    readiness: options.readiness,
    routes: (app) => {
      app.use(requireAuthentication(options.verifier, options.logger));
      registerOperations(app, tenantOperations, tenantHandlers(options.tenants));
      registerOperations(
        app,
        acceptOperations,
        acceptHandlers(options.invitations, options.logger),
      );
      registerOperations(
        app,
        selfServiceOperations,
        selfServiceHandlers(options.selfService, options.logger),
      );
      // The whole group answers the operator's own client only (docs/adr/0038).
      registerOperations(app, operatorOperations, operatorHandlers(options.operator), {
        authorize: callingServiceGuard(OPERATOR_SERVICE),
      });
      const authorize = authorizeOperations(options.access, options.logger);
      registerOperations(app, memberOperations, memberHandlers(options.members, options.logger), {
        authorize,
      });
      registerOperations(
        app,
        invitationOperations,
        invitationHandlers(options.invitations, options.logger),
        { authorize },
      );
    },
  });
}

/** The OpenAPI document of this service; openapi.json is generated from it (pnpm openapi). */
export function openApiDocument(): Record<string, unknown> {
  return buildOpenApiDocument(API_INFO, [
    ...tenantOperations,
    ...selfServiceOperations,
    ...acceptOperations,
    ...memberOperations,
    ...invitationOperations,
    ...operatorOperations,
  ]);
}
