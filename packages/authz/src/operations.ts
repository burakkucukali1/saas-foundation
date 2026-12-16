import { bearerToken, principalOf } from '@workspace/auth';
import { isPermission, RESOURCE_TYPE } from '@workspace/contracts';
import {
  HttpProblem,
  TENANT_PARAM,
  type ApiOperation,
  type OperationGuard,
  type RegisterOperationsOptions,
} from '@workspace/http';
import type { Logger } from '@workspace/logger';
import { AccessUnavailableError, type AccessClient } from './access-client.ts';

// Deny by default (docs/adr/0013): every operation of a service declares the permission it needs and
// lives under /tenants/:tenantId, and each request is let through only when the access service says
// that the caller holds that permission in that tenant. An operation that declares no permission, a
// permission outside the catalog or no tenant keeps the service from starting.

/** The path parameter that carries the tenant of every guarded operation, as @workspace/http has it. */
export { TENANT_PARAM };

function assertGuardable(operation: ApiOperation): string {
  const { permission, resource } = operation;
  if (permission === undefined) {
    throw new Error(
      `${operation.operationId}: every operation needs a permission (deny by default)`,
    );
  }
  if (!isPermission(permission)) {
    throw new Error(`${operation.operationId}: ${permission} is not in the permission catalog`);
  }
  if (!new RegExp(`/:${TENANT_PARAM}(/|$)`).test(operation.path)) {
    throw new Error(`${operation.operationId}: the path must carry :${TENANT_PARAM}`);
  }
  if (resource !== undefined && !RESOURCE_TYPE.test(resource.type)) {
    throw new Error(`${operation.operationId}: invalid resource type ${resource.type}`);
  }
  return permission;
}

function paramOf(params: unknown, name: string): string {
  const value: unknown =
    typeof params === 'object' && params !== null
      ? (params as Record<string, unknown>)[name]
      : undefined;
  if (typeof value !== 'string') throw new Error(`The path parameter ${name} is missing.`);
  return value;
}

/**
 * The `authorize` option of registerOperations. Mount it behind requireAuthentication: the guard
 * reads the verified caller, and fails (500) on a route without it.
 */
export function authorizeOperations(
  client: AccessClient,
  logger: Pick<Logger, 'error' | 'info'>,
): NonNullable<RegisterOperationsOptions['authorize']> {
  return (operation): OperationGuard => {
    const permission = assertGuardable(operation);
    const { resource } = operation;
    return async (input, request, response) => {
      const principal = principalOf(response);
      const token = bearerToken(request.get('authorization'));
      if (token === undefined) throw new Error('Guarded route without a bearer token.');
      const tenantId = paramOf(input.params, TENANT_PARAM);
      let allowed: boolean;
      try {
        allowed = await client.isAllowed({
          token,
          subject: principal.subject,
          tenantId,
          permission,
          ...(resource === undefined
            ? {}
            : { resource: { type: resource.type, id: paramOf(input.params, resource.param) } }),
        });
      } catch (error) {
        if (!(error instanceof AccessUnavailableError)) throw error;
        logger.error({ reason: error.message }, 'access decision unavailable');
        throw new HttpProblem(503);
      }
      if (!allowed) {
        logger.info({ permission, tenantId }, 'access denied');
        throw new HttpProblem(403);
      }
    };
  };
}
