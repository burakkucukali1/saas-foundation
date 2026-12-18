// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// Deny by default (docs/adr/0013): every operation requires a valid access token (Bearer, from
// Keycloak; docs/adr/0009) and names the permission it needs. The access service decides whether the
// caller holds it in the tenant of the path; the database keeps tenants apart as well (row-level
// security, docs/adr/0010). There is deliberately no operation that changes a tenant's plan: the
// tenant's own users must not choose their plan; operators do (src/cli.ts), later billing
// (docs/adr/0019).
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
  {
    operationId: 'recordUsage',
    method: 'post',
    path: '/tenants/:tenantId/usage/:meter',
    summary: "Record usage of a monthly meter, if the plan's limit allows all of it",
    params: meterParams,
    body: recordUsageBody,
    responses: { 200: { description: 'The usage after recording', schema: meterUsageSchema } },
    problems: [404, 409, 422],
    permission: 'entitlement.usage.record',
  },
] as const satisfies readonly ApiOperation[];
