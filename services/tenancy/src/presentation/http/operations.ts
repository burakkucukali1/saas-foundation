// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// Every operation requires a valid access token (Bearer, from Keycloak; docs/adr/0009) and answers
// 401 without one. Tenants are read as the caller sees them: only those they are a member of.
import type { ApiInfo, ApiOperation } from '@workspace/http';
import { subjectSchema } from '@workspace/contracts';
import { z } from 'zod';
import { TENANT_SLUG } from '../../domain/tenant.ts';

export const API_INFO: ApiInfo = {
  title: 'tenancy service',
  version: '0.1.0',
  description:
    'The tenant registry and memberships. Every operation requires a Bearer access token; a tenant the caller is not a member of answers 403, whether or not it exists.',
};

export const tenantSchema = z.strictObject({
  id: z.uuid(),
  slug: z.string().regex(TENANT_SLUG),
  name: z.string(),
});

export const tenantParams = z.strictObject({ tenantSlug: z.string().regex(TENANT_SLUG) });

export const listTenantsQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

export const tenantOperations = [
  {
    operationId: 'listMyTenants',
    method: 'get',
    path: '/me/tenants',
    summary: "The caller's tenants, by slug",
    query: listTenantsQuery,
    responses: {
      200: {
        description: 'The tenants the caller is a member of',
        schema: z.strictObject({ items: z.array(tenantSchema) }),
      },
    },
    problems: [401],
  },
  {
    operationId: 'getTenant',
    method: 'get',
    path: '/tenants/:tenantSlug',
    summary: 'A tenant the caller is a member of',
    params: tenantParams,
    responses: { 200: { description: 'The tenant', schema: tenantSchema } },
    problems: [401, 403],
  },
] as const satisfies readonly ApiOperation[];

/** The member API's tenant is its id, as in every guarded operation (docs/adr/0013, 0024). */
export const membersParams = z.strictObject({ tenantId: z.uuid() });

export const memberParams = z.strictObject({ tenantId: z.uuid(), subject: subjectSchema });

export const memberSchema = z.strictObject({
  subject: subjectSchema.describe("The user's id (Keycloak's sub)"),
  since: z.iso.datetime(),
});

/** '.' and '..' are path segments a URL drops: such a member could not be removed again. */
export const addMemberBody = z.strictObject({
  subject: subjectSchema.refine(
    (subject) => subject !== '.' && subject !== '..',
    'must not be a dot segment',
  ),
});

/**
 * A tenant's members (docs/adr/0024). Deny by default: each names the permission it needs, and the
 * access service decides whether the caller holds it in the tenant of the path. A member is added
 * without a role: roles are given through the access service.
 */
export const memberOperations = [
  {
    operationId: 'listMembers',
    method: 'get',
    path: '/tenants/:tenantId/members',
    summary: "The tenant's members, oldest first",
    params: membersParams,
    responses: {
      200: {
        description: 'The members',
        schema: z.strictObject({ items: z.array(memberSchema) }),
      },
    },
    permission: 'tenancy.members.read',
  },
  {
    operationId: 'addMember',
    method: 'post',
    path: '/tenants/:tenantId/members',
    summary:
      "Add a user as a member, without a role, within the plan's member limit (asked of the entitlement service with the caller's token)",
    params: membersParams,
    body: addMemberBody,
    responses: { 201: { description: 'The new member', schema: memberSchema } },
    problems: [409],
    permission: 'tenancy.members.manage',
  },
  {
    operationId: 'removeMember',
    method: 'delete',
    path: '/tenants/:tenantId/members/:subject',
    summary:
      'Remove a member that holds no role any more (asked of the access service with the caller’s token)',
    params: memberParams,
    responses: { 204: { description: 'Removed' } },
    problems: [404, 409],
    permission: 'tenancy.members.manage',
  },
] as const satisfies readonly ApiOperation[];
