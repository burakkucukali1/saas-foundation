// Presentation layer: the operator's reads (docs/adr/0038). Each handler first refuses every caller
// but the operator's own client (requireCallingService, docs/adr/0034); the use cases record the
// operator's client as who acted.
import { OPERATOR_SERVICE } from '@workspace/contracts';
import { principalOf, requireCallingService } from '@workspace/auth';
import { bindRequestTenant, HttpProblem, type OperationHandlers } from '@workspace/http';
import type { Response } from 'express';
import type { z } from 'zod';
import type { Member } from '../../application/members.ts';
import {
  OperatorTenantNotFoundError,
  type OperatorTenant,
  type OperatorUseCases,
} from '../../application/operator.ts';
import { correlationId } from './member-handlers.ts';
import type { memberSchema, operatorOperations, operatorTenantSchema } from './operations.ts';

function tenantJson(tenant: OperatorTenant): z.input<typeof operatorTenantSchema> {
  return {
    id: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    placement: tenant.placement,
    status: tenant.status,
    createdAt: tenant.createdAt.toISOString(),
  };
}

function memberJson(member: Member): z.input<typeof memberSchema> {
  return { subject: member.subject, since: member.since.toISOString() };
}

/** The operator's client, once it is the caller; 403 for anyone else. */
function operatorOf(response: Response): string {
  requireCallingService(response, OPERATOR_SERVICE);
  return principalOf(response).clientId;
}

async function found<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof OperatorTenantNotFoundError) throw new HttpProblem(404);
    throw error;
  }
}

export function operatorHandlers(
  operator: OperatorUseCases,
): OperationHandlers<typeof operatorOperations> {
  return {
    listTenantsForOperator: async ({ query }, _request, response) => {
      const who = operatorOf(response);
      const items = await operator.listTenants(
        who,
        { limit: query.limit, ...(query.after === undefined ? {} : { afterSlug: query.after }) },
        correlationId(),
      );
      response.json({ items: items.map(tenantJson) });
    },
    getTenantForOperator: async ({ params }, _request, response) => {
      const who = operatorOf(response);
      const tenant = await found(operator.showTenant(who, params.tenant, correlationId()));
      bindRequestTenant(tenant.id);
      response.json(tenantJson(tenant));
    },
    listMembersForOperator: async ({ params }, _request, response) => {
      const who = operatorOf(response);
      bindRequestTenant(params.tenantId);
      const items = await found(operator.listMembers(who, params.tenantId, correlationId()));
      response.json({ items: items.map(memberJson) });
    },
  };
}
