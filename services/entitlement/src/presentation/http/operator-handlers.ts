// Presentation layer: the operator's operations (docs/adr/0038). Each handler first refuses every
// caller but the operator's own client (requireCallingService, docs/adr/0034); the use cases record
// the operator's client as who acted.
import { principalOf, requireCallingService } from '@workspace/auth';
import { OPERATOR_SERVICE } from '@workspace/contracts';
import { bindRequestTenant, HttpProblem, type OperationHandlers } from '@workspace/http';
import type { Response } from 'express';
import { UnknownPlanError, type EntitlementUseCases } from '../../application/entitlements.ts';
import { correlationId, entitlementsJson } from './handlers.ts';
import type { operatorOperations } from './operations.ts';

/** The operator's client, once it is the caller; 403 for anyone else. */
function operatorOf(response: Response): string {
  requireCallingService(response, OPERATOR_SERVICE);
  return principalOf(response).clientId;
}

export function operatorHandlers(
  entitlements: EntitlementUseCases,
): OperationHandlers<typeof operatorOperations> {
  return {
    getEntitlementsForOperator: async ({ params }, _request, response) => {
      const operator = operatorOf(response);
      bindRequestTenant(params.tenantId);
      const found = await entitlements.getEntitlementsForOperator(
        params.tenantId,
        operator,
        correlationId(),
      );
      response.json(entitlementsJson(found));
    },
    assignPlanForOperator: async ({ params, body }, _request, response) => {
      const operator = operatorOf(response);
      bindRequestTenant(params.tenantId);
      const assignment = await entitlements
        .assignPlanForOperator(params.tenantId, body.plan, operator, correlationId())
        .catch((error: unknown) => {
          if (error instanceof UnknownPlanError) {
            throw new HttpProblem(422, { detail: error.message });
          }
          throw error;
        });
      response.json(assignment);
    },
  };
}
