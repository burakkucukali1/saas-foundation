// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// Every operation requires a valid access token (Bearer, from Keycloak; docs/adr/0009) and answers
// 401 without one. Tenants are read as the caller sees them: only those they are a member of.
import type { ApiInfo, ApiOperation } from '@workspace/http';
import { subjectSchema } from '@workspace/contracts';
import { z } from 'zod';
import { INVITATION_LOCALES } from '../../domain/invitation.ts';
import { TENANT_SLUG } from '../../domain/tenant.ts';

export const API_INFO: ApiInfo = {
  title: 'tenancy service',
  version: '0.1.0',
  description:
    'The tenant registry, memberships and invitations. Every operation requires a Bearer access token; a tenant the caller is not a member of answers 403, whether or not it exists.',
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

export const invitationParams = z.strictObject({ tenantId: z.uuid(), invitationId: z.uuid() });

export const invitationSchema = z.strictObject({
  id: z.uuid(),
  email: z.string().describe('The address it went to, in lowercase'),
  invitedBy: subjectSchema.describe('The member who invited'),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});

export const createInvitationBody = z.strictObject({
  email: z.email().max(254).describe('The address to invite'),
  locale: z.enum(INVITATION_LOCALES).describe('The language of the email'),
});

export const acceptInvitationBody = z.strictObject({
  token: z.string().min(1).max(200).describe("The token of the invitation's link"),
});

/**
 * A tenant's members (docs/adr/0024). Deny by default: each names the permission it needs, and the
 * access service decides whether the caller holds it in the tenant of the path. Members join by
 * accepting an invitation (docs/adr/0035), without a role: roles are given through the access
 * service.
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
    operationId: 'removeMember',
    method: 'delete',
    path: '/tenants/:tenantId/members/:subject',
    summary:
      'Remove a member that holds no role any more (reserved in the access service with this service’s own token)',
    params: memberParams,
    responses: { 204: { description: 'Removed' } },
    problems: [404, 409],
    permission: 'tenancy.members.manage',
  },
] as const satisfies readonly ApiOperation[];

/**
 * A tenant's invitations (docs/adr/0035), guarded like the members: the access service decides on
 * the permission in the tenant of the path.
 */
export const invitationOperations = [
  {
    operationId: 'listInvitations',
    method: 'get',
    path: '/tenants/:tenantId/invitations',
    summary: "The tenant's open invitations, newest first: each holds a seat of the member limit",
    params: membersParams,
    responses: {
      200: {
        description: 'The open invitations',
        schema: z.strictObject({ items: z.array(invitationSchema) }),
      },
    },
    permission: 'tenancy.members.read',
  },
  {
    operationId: 'createInvitation',
    method: 'post',
    path: '/tenants/:tenantId/invitations',
    summary:
      "Invite an address: within the plan's member limit (asked of the entitlement service with the caller's token), the notification service emails a single-use link before this answers",
    params: membersParams,
    body: createInvitationBody,
    responses: { 201: { description: 'The invitation, emailed', schema: invitationSchema } },
    problems: [409, 503],
    permission: 'tenancy.members.manage',
  },
  {
    operationId: 'revokeInvitation',
    method: 'delete',
    path: '/tenants/:tenantId/invitations/:invitationId',
    summary: 'Withdraw an open invitation: its link stops working, and its seat is free again',
    params: invitationParams,
    responses: { 204: { description: 'Withdrawn' } },
    problems: [404],
    permission: 'tenancy.members.manage',
  },
] as const satisfies readonly ApiOperation[];

/**
 * Accepting an invitation (docs/adr/0035). No permission: the caller is no member yet. The link's
 * token is the right, for the signed-in user whose verified address it went to.
 */
export const acceptOperations = [
  {
    operationId: 'acceptInvitation',
    method: 'post',
    path: '/invitations/accept',
    summary:
      "Accept an invitation with its link's token: the caller, signed in with the address it went to, becomes a member without a role",
    body: acceptInvitationBody,
    responses: {
      200: { description: 'The tenant the caller is now a member of', schema: tenantSchema },
    },
    problems: [401, 403, 404],
  },
] as const satisfies readonly ApiOperation[];
