// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// Every operation requires a valid access token (Bearer, from Keycloak; docs/adr/0009) and answers
// 401 without one. Tenants are read as the caller sees them: only those they are a member of.
import type { ApiInfo, ApiOperation } from '@workspace/http';
import { subjectSchema } from '@workspace/contracts';
import { z } from 'zod';
import { INVITATION_LOCALES } from '../../domain/invitation.ts';
import { TENANT_STATUSES } from '../../domain/provisioning.ts';
import { PLACEMENTS, TENANT_SLUG } from '../../domain/tenant.ts';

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

export const createTenantBody = z.strictObject({
  slug: z.string().regex(TENANT_SLUG).describe("The tenant's name in URLs"),
  // PostgreSQL text cannot store NUL characters, and a line break has no place in a name.
  name: z
    .string()
    .min(1)
    .max(200)
    .regex(/^\P{Cc}*$/u, 'must not contain control characters')
    .refine((value) => value.trim() !== '', 'must not be blank'),
  locale: z.enum(INVITATION_LOCALES).describe('The language of the welcome email'),
});

/**
 * Self-service (docs/adr/0039). No permission: the caller belongs to no tenant yet. The rule is the
 * guard: a verified address, and no tenant of their own or of anyone's.
 */
export const selfServiceOperations = [
  {
    operationId: 'createTenant',
    method: 'post',
    path: '/tenants',
    summary:
      'Make a tenant for yourself, as its owner, through the provisioning saga: only with a verified address, and only while you are a member of no tenant. A welcome email follows.',
    body: createTenantBody,
    responses: { 201: { description: 'The tenant, active', schema: tenantSchema } },
    problems: [401, 403, 409, 422, 503],
  },
] as const satisfies readonly ApiOperation[];

/** The member API's tenant is its id, as in every guarded operation (docs/adr/0013, 0024). */
export const membersParams = z.strictObject({ tenantId: z.uuid() });

export const memberParams = z.strictObject({ tenantId: z.uuid(), subject: subjectSchema });

export const memberSchema = z.strictObject({
  subject: subjectSchema.describe("The user's id (Keycloak's sub)"),
  since: z.iso.datetime(),
});

/**
 * A member as other members see them (docs/adr/0052). The operator's list has no names or addresses
 * (memberSchema): an operator needs none to see who is in a tenant.
 */
export const listedMemberSchema = memberSchema.extend({
  name: z.string().optional().describe('From the identity provider; absent when it has none'),
  email: z.string().optional().describe('Only an address the user verified'),
});

/** A system role by key, or a role of the tenant by id, as in the access service. */
export const invitedRoleSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('system'), key: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/) }),
  z.strictObject({ kind: z.literal('tenant'), roleId: z.uuid() }),
]);

export const invitationParams = z.strictObject({ tenantId: z.uuid(), invitationId: z.uuid() });

export const invitationSchema = z.strictObject({
  id: z.uuid(),
  email: z.string().describe('The address it went to, in lowercase'),
  invitedBy: subjectSchema.describe('The member who invited'),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  role: invitedRoleSchema.optional().describe('The role offered; absent: none'),
});

export const createInvitationBody = z.strictObject({
  email: z.email().max(254).describe('The address to invite'),
  locale: z.enum(INVITATION_LOCALES).describe('The language of the email'),
  role: invitedRoleSchema
    .optional()
    .describe('The role to give tenant-wide on acceptance; the caller must be allowed to give it'),
});

export const resendInvitationBody = createInvitationBody.pick({ locale: true });

export const acceptInvitationBody = z.strictObject({
  token: z.string().min(1).max(200).describe("The token of the invitation's link"),
});

/**
 * A tenant's members (docs/adr/0024). Deny by default: each names the permission it needs, and the
 * access service decides whether the caller holds it in the tenant of the path. Members join by
 * accepting an invitation (docs/adr/0035); the access service gives the role it offered.
 */
export const memberOperations = [
  {
    operationId: 'listMembers',
    method: 'get',
    path: '/tenants/:tenantId/members',
    summary:
      "The tenant's members, oldest first, with the name and verified address the identity provider has for them; both are left out when it gives no answer in time",
    params: membersParams,
    responses: {
      200: {
        description: 'The members',
        schema: z.strictObject({ items: z.array(listedMemberSchema) }),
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
    permission: 'tenancy.members.manage',
  },
  {
    operationId: 'createInvitation',
    method: 'post',
    path: '/tenants/:tenantId/invitations',
    summary:
      "Invite an address: within the plan's member limit (asked of the entitlement service with the caller's token), the notification service emails a single-use link before this answers. A role offered must be one the caller may give (asked of the access service with the caller's token): 403 `role-not-allowed`, 409 `role-gone`",
    params: membersParams,
    body: createInvitationBody,
    responses: { 201: { description: 'The invitation, emailed', schema: invitationSchema } },
    problems: [409, 503],
    permission: 'tenancy.members.manage',
  },
  {
    operationId: 'resendInvitation',
    method: 'post',
    path: '/tenants/:tenantId/invitations/:invitationId/resend',
    summary:
      'Send an open invitation again: a new one, with a new link and lifetime, takes the place of the old one, whose link stops working. The rules and answers are those of createInvitation, the daily limit included; the caller becomes the inviter and must be allowed to give the role offered',
    params: invitationParams,
    body: resendInvitationBody,
    responses: { 201: { description: 'The new invitation, emailed', schema: invitationSchema } },
    problems: [404, 409, 503],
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

export const operatorTenantSchema = z.strictObject({
  id: z.uuid(),
  slug: z.string().regex(TENANT_SLUG),
  name: z.string(),
  placement: z.enum(PLACEMENTS),
  status: z.enum(TENANT_STATUSES),
  createdAt: z.iso.datetime(),
});

export const operatorTenantsQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  after: z.string().regex(TENANT_SLUG).optional().describe('The last slug of the page before'),
});

export const operatorTenantParams = z.strictObject({
  tenant: z.union([z.uuid(), z.string().regex(TENANT_SLUG)]).describe("The tenant's slug or id"),
});

const OPERATOR_ONLY =
  'Only the operator’s own client (`operator-service`, docs/adr/0038) may call it; every other token, a user’s included, gets 403. Each tenant shown is recorded in its audit trail (`tenancy.operator.acted.v1`) before the answer.';

/**
 * The operator's reads (docs/adr/0038), for `pnpm cli`. No permission of a tenant: the caller must be
 * the operator's own client, which the group's guard (callingServiceGuard) and each handler check.
 */
export const operatorOperations = [
  {
    operationId: 'listTenantsForOperator',
    method: 'get',
    path: '/operator/tenants',
    summary: `Every tenant, in any status, by slug. ${OPERATOR_ONLY}`,
    query: operatorTenantsQuery,
    responses: {
      200: {
        description: 'A page of tenants',
        schema: z.strictObject({ items: z.array(operatorTenantSchema) }),
      },
    },
    authenticated: true,
    problems: [403],
  },
  {
    operationId: 'getTenantForOperator',
    method: 'get',
    path: '/operator/tenants/:tenant',
    summary: `A tenant by its slug or id. ${OPERATOR_ONLY}`,
    params: operatorTenantParams,
    responses: { 200: { description: 'The tenant', schema: operatorTenantSchema } },
    authenticated: true,
    problems: [403, 404],
  },
  {
    operationId: 'listMembersForOperator',
    method: 'get',
    path: '/operator/tenants/:tenantId/members',
    summary: `A tenant's members, oldest first. ${OPERATOR_ONLY}`,
    params: membersParams,
    responses: {
      200: {
        description: 'The members',
        schema: z.strictObject({ items: z.array(memberSchema) }),
      },
    },
    authenticated: true,
    problems: [403, 404],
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
      "Accept an invitation with its link's token: the caller, signed in with the address it went to, becomes a member. The access service gives the role it offered a moment later, if the inviter may still give it",
    body: acceptInvitationBody,
    responses: {
      200: { description: 'The tenant the caller is now a member of', schema: tenantSchema },
    },
    problems: [401, 403, 404],
  },
] as const satisfies readonly ApiOperation[];
