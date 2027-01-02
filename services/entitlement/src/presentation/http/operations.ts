// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// Deny by default (docs/adr/0013): every operation requires a valid access token (Bearer, from
// Keycloak; docs/adr/0009) and names the permission it needs. The access service decides whether the
// caller holds it in the tenant of the path; the database keeps tenants apart as well (row-level
// security, docs/adr/0010). No operation a tenant's users can call changes its plan: operators do,
// through the operator-only operations below (docs/adr/0038), and billing does through its events
// (docs/adr/0037). Nor does any of them record usage: only the service that measures it does
// (docs/adr/0068).
import { ENTITLEMENT_KEY } from '@workspace/contracts';
import type { ApiInfo, ApiOperation } from '@workspace/http';
import { z } from 'zod';
import { MAX_QUANTITY } from '../../domain/usage.ts';

export const API_INFO: ApiInfo = {
  title: 'entitlement service',
  version: '0.1.0',
  description:
    "A tenant's plan, the features and limits it gives, and the usage counted against them.",
};

const key = z.string().regex(ENTITLEMENT_KEY);
const limit = z.number().int().nonnegative().nullable().describe('null: unlimited');

export const meterUsageSchema = z.strictObject({
  meter: key,
  kind: z.enum(['gauge', 'monthly']),
  limit,
  used: z.number().int().nonnegative(),
  periodStart: z.iso.date().optional(),
});

export const entitlementsSchema = z.strictObject({
  plan: z.strictObject({ key, name: z.string() }),
  features: z.array(key),
  meters: z.array(meterUsageSchema),
});

export const featureSchema = z.strictObject({ feature: key, enabled: z.boolean() });

/** All of a tenant's data is the tenant's; its id leads the path (docs/adr/0010). */
export const tenantParams = z.strictObject({ tenantId: z.uuid() });

export const featureParams = z.strictObject({ tenantId: z.uuid(), feature: key });

export const meterParams = z.strictObject({ tenantId: z.uuid(), meter: key });

export const recordUsageBody = z.strictObject({
  quantity: z.number().int().min(1).max(MAX_QUANTITY),
});

export const entitlementOperations = [
  {
    operationId: 'getEntitlements',
    method: 'get',
    path: '/tenants/:tenantId/entitlements',
    summary: "The tenant's plan, its features, and each meter's limit and usage",
    params: tenantParams,
    responses: { 200: { description: 'The entitlements', schema: entitlementsSchema } },
    permission: 'entitlement.entitlements.read',
  },
  {
    operationId: 'getFeature',
    method: 'get',
    path: '/tenants/:tenantId/features/:feature',
    summary: "Whether the tenant's plan includes a feature",
    params: featureParams,
    responses: { 200: { description: 'The feature', schema: featureSchema } },
    problems: [404],
    permission: 'entitlement.entitlements.read',
  },
] as const satisfies readonly ApiOperation[];

/**
 * Operations only another service may call, with its own identity (docs/adr/0034, 0068): the handler
 * checks the calling service, and every user gets 403, the owner included. They name no permission,
 * so the access service is not asked.
 */
export const serviceOperations = [
  {
    operationId: 'recordUsage',
    method: 'post',
    path: '/tenants/:tenantId/usage/:meter',
    summary:
      "Record usage of a monthly meter, if the plan's limit allows all of it (only the own token of the service that measures the meter)",
    params: meterParams,
    body: recordUsageBody,
    responses: { 200: { description: 'The usage after recording', schema: meterUsageSchema } },
    authenticated: true,
    problems: [403, 404, 409, 422],
  },
] as const satisfies readonly ApiOperation[];

export const assignPlanBody = z.strictObject({ plan: key.describe('A plan of the catalog') });

export const planAssignmentSchema = z.strictObject({
  plan: key,
  previousPlan: key,
  changed: z.boolean().describe('False when the tenant was on that plan already'),
});

const OPERATOR_ONLY =
  'Only the operator’s own client (`operator-service`, docs/adr/0038) may call it; every other token, a user’s included, gets 403. The action is recorded in the tenant’s audit trail (`entitlement.operator.acted.v1`) in the same transaction.';

/**
 * The operator's operations (docs/adr/0038), for `pnpm cli`. No permission of a tenant: the caller
 * must be the operator's own client, which the group's guard (callingServiceGuard) and each handler
 * check.
 */
export const operatorOperations = [
  {
    operationId: 'getEntitlementsForOperator',
    method: 'get',
    path: '/operator/tenants/:tenantId/entitlements',
    summary: `The tenant's plan, its features, and each meter's limit and usage. ${OPERATOR_ONLY}`,
    params: tenantParams,
    responses: { 200: { description: 'The entitlements', schema: entitlementsSchema } },
    authenticated: true,
    problems: [403],
  },
  {
    operationId: 'assignPlanForOperator',
    method: 'put',
    path: '/operator/tenants/:tenantId/plan',
    summary: `Put the tenant on a plan of the catalog; nobody is removed on a downgrade (docs/adr/0024). ${OPERATOR_ONLY}`,
    params: tenantParams,
    body: assignPlanBody,
    responses: { 200: { description: 'The plan before and after', schema: planAssignmentSchema } },
    authenticated: true,
    problems: [403, 422],
  },
] as const satisfies readonly ApiOperation[];
