// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// Version 1 (docs/adr/0013): every path starts with /v1; a change that is not backwards compatible
// gets /v2 next to it. Every operation requires a valid access token (Bearer, from Keycloak;
// docs/adr/0009) and answers 401 without one. The caller is always the token's subject.
//
// The access service guards its own operations with its own decisions, inside the use cases, not
// with @workspace/authz (which would ask this service over HTTP): each operation names the permission
// it needs in its summary. Deny by default: a caller without it gets 403, whether or not the tenant
// exists. The exceptions are for one service's own identity, which their handlers check
// (docs/adr/0034): `createRemoval` for tenancy, `listPermittedSubjects` for the notifier.
import {
  decisionRequest,
  decisionResponse,
  LOCALES,
  permittedSubjectsRequest,
  permittedSubjectsResponse,
  resourceRef,
  subjectSchema,
} from '@workspace/contracts';
import type { ApiInfo, ApiOperation } from '@workspace/http';
import { z } from 'zod';
import { MAX_ROLE_NAME, ROLE_KEY } from '../../domain/access.ts';

export const API_INFO: ApiInfo = {
  title: 'access service',
  version: '1.0.0',
  description:
    "Permissions, roles and assignments per tenant, and the decision API the other services ask. Every operation requires a Bearer access token. The permission catalog and the system roles are code (@workspace/contracts); a tenant's roles and assignments are data.",
};

const permissionKey = z.string().min(1).max(200);

/** What people call a role, by language. */
const roleNames = z.record(z.string(), z.string());

export const roleSchema = z.strictObject({
  id: z.uuid(),
  key: z.string().describe('Made once, and never changed'),
  names: roleNames.describe('The name in every language'),
  name: z.string().describe('The name in the default language').meta({ deprecated: true }),
  permissions: z.array(permissionKey),
  /** Permissions the catalog no longer has: they grant nothing; edit or delete the role. */
  unknownPermissions: z.array(permissionKey),
  createdAt: z.iso.datetime(),
});

export const systemRoleSchema = z.strictObject({
  key: z.string(),
  names: roleNames,
  description: z.string(),
  permissions: z.array(permissionKey),
});

const rolePermissions = z.array(z.string().min(1).max(200)).min(1).max(200);

/**
 * A name for every language. A caller from before docs/adr/0060 sends one `name`, which is then the
 * role's name in all of them; an edit that sends the `name` it was given keeps them all.
 */
export const createRoleBody = z.union([
  z.strictObject({
    names: z.record(z.enum(LOCALES), z.string().min(1).max(MAX_ROLE_NAME)),
    permissions: rolePermissions,
  }),
  z
    .strictObject({
      name: z.string().min(1).max(MAX_ROLE_NAME),
      permissions: rolePermissions,
    })
    .meta({ deprecated: true }),
]);

/** A role's new names and permissions: the whole role, replaced. */
export const updateRoleBody = createRoleBody;

/** A system role by key, or a role of the tenant by id. */
export const roleRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('system'), key: z.string().regex(ROLE_KEY) }),
  z.strictObject({ kind: z.literal('tenant'), roleId: z.uuid() }),
]);

/** Absent resource: the whole tenant. */
export const assignmentSchema = z.strictObject({
  id: z.uuid(),
  subject: z.string(),
  role: roleRefSchema,
  resource: resourceRef.optional(),
  createdAt: z.iso.datetime(),
});

export const createAssignmentBody = z.strictObject({
  subject: subjectSchema,
  role: roleRefSchema,
  resource: resourceRef.optional(),
});

export const checkAssignmentBody = z.strictObject({ role: roleRefSchema });

export const tenantParams = z.strictObject({ tenantId: z.uuid() });
export const roleParams = z.strictObject({ tenantId: z.uuid(), roleId: z.uuid() });
export const assignmentParams = z.strictObject({ tenantId: z.uuid(), assignmentId: z.uuid() });

/** A member's removal, reserved before the tenancy service deletes the membership. */
export const createRemovalBody = z.strictObject({
  subject: subjectSchema,
  /** The membership version the tenancy service gives the removal's event. */
  version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});

export const listAssignmentsQuery = z.strictObject({
  subject: subjectSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const accessOperations = [
  {
    operationId: 'decide',
    method: 'post',
    path: '/v1/tenants/:tenantId/decisions',
    summary:
      'May the caller do this? Answers for the token’s subject only; unknown permissions are denied',
    params: tenantParams,
    body: decisionRequest,
    responses: { 200: { description: 'The decision', schema: decisionResponse } },
    authenticated: true,
    problems: [401],
  },
  {
    operationId: 'listMyPermissions',
    method: 'get',
    path: '/v1/tenants/:tenantId/permissions',
    summary:
      'Everything the caller may do tenant-wide. Answers for the token’s subject only; an app uses it to show what is allowed, and every operation still checks for itself',
    params: tenantParams,
    responses: {
      200: {
        description: 'The permissions, in the catalog’s order; none for a stranger to the tenant',
        schema: z.strictObject({ permissions: z.array(permissionKey) }),
      },
    },
    authenticated: true,
    problems: [401],
  },
  {
    operationId: 'listRoles',
    method: 'get',
    path: '/v1/tenants/:tenantId/roles',
    summary:
      'The system roles and the tenant’s roles (needs access.roles.read, which every member has)',
    params: tenantParams,
    responses: {
      200: {
        description: 'The roles; a role naming permissions the catalog lacks lists them',
        schema: z.strictObject({
          systemRoles: z.array(systemRoleSchema),
          items: z.array(roleSchema),
          /** Every permission of the catalog: what a tenant role may name. */
          permissions: z.array(permissionKey),
        }),
      },
    },
    authenticated: true,
    problems: [401, 403],
  },
  {
    operationId: 'createRole',
    method: 'post',
    path: '/v1/tenants/:tenantId/roles',
    summary:
      'Create a role of the tenant (needs access.roles.manage and every permission of the role). The audit trail keeps role names for good: they must not name a person',
    params: tenantParams,
    body: createRoleBody,
    responses: { 201: { description: 'The created role', schema: roleSchema } },
    authenticated: true,
    problems: [401, 403, 409, 422],
  },
  {
    operationId: 'updateRole',
    method: 'put',
    path: '/v1/tenants/:tenantId/roles/:roleId',
    summary:
      'Replace the names and permissions of a role of the tenant; its key stays (needs access.roles.manage and every permission the role holds before and after); system roles cannot be changed. The audit trail keeps role names for good: they must not name a person',
    params: roleParams,
    body: updateRoleBody,
    responses: { 200: { description: 'The changed role', schema: roleSchema } },
    authenticated: true,
    problems: [401, 403, 404, 409, 422],
  },
  {
    operationId: 'deleteRole',
    method: 'delete',
    path: '/v1/tenants/:tenantId/roles/:roleId',
    summary:
      'Delete a role and its assignments (needs access.roles.manage and every permission of the role); 409 when the role changed meanwhile',
    params: roleParams,
    responses: { 204: { description: 'Deleted' } },
    authenticated: true,
    problems: [401, 403, 404, 409],
  },
  {
    operationId: 'listAssignments',
    method: 'get',
    path: '/v1/tenants/:tenantId/assignments',
    summary:
      'The tenant’s assignments, oldest first (needs access.assignments.read, which every member has)',
    params: tenantParams,
    query: listAssignmentsQuery,
    responses: {
      200: {
        description: 'The assignments; hasMore is true when the limit cut the list short',
        schema: z.strictObject({ items: z.array(assignmentSchema), hasMore: z.boolean() }),
      },
    },
    authenticated: true,
    problems: [401, 403],
  },
  {
    operationId: 'createAssignment',
    method: 'post',
    path: '/v1/tenants/:tenantId/assignments',
    summary:
      'Give a subject a role, tenant-wide or for one resource (needs access.assignments.manage and every permission of the role for that scope). Nobody can give the system role owner',
    params: tenantParams,
    body: createAssignmentBody,
    responses: { 201: { description: 'The created assignment', schema: assignmentSchema } },
    authenticated: true,
    problems: [401, 403, 404, 409],
  },
  {
    operationId: 'checkAssignment',
    method: 'post',
    path: '/v1/tenants/:tenantId/assignment-checks',
    summary:
      'May the caller give this role tenant-wide? Changes nothing; answers as createAssignment would (needs access.assignments.manage and every permission of the role)',
    params: tenantParams,
    body: checkAssignmentBody,
    responses: { 204: { description: 'The caller may give the role' } },
    authenticated: true,
    problems: [401, 403, 404],
  },
  {
    operationId: 'deleteAssignment',
    method: 'delete',
    path: '/v1/tenants/:tenantId/assignments/:assignmentId',
    summary:
      'Take an assignment away (needs access.assignments.manage and every permission of its role for its scope)',
    params: assignmentParams,
    responses: { 204: { description: 'Deleted' } },
    authenticated: true,
    problems: [401, 403, 404],
  },
  {
    operationId: 'listPermittedSubjects',
    method: 'post',
    path: '/v1/tenants/:tenantId/permitted-subjects',
    summary:
      'Which of these subjects may do this tenant-wide now? For notifications to people who are not there. Only the notification service’s own token (client notifier-service, docs/adr/0069); any other caller, a user included, gets 403',
    params: tenantParams,
    body: permittedSubjectsRequest,
    responses: {
      200: { description: 'Those who may, each once', schema: permittedSubjectsResponse },
    },
    authenticated: true,
    problems: [401, 403],
  },
  {
    operationId: 'createRemoval',
    method: 'post',
    path: '/v1/tenants/:tenantId/removals',
    summary:
      'Reserve a member’s removal, which the tenancy service then completes: refused (409) while the subject holds any role, and from then on no role is given to it until its next membership event. Only the tenancy service’s own token (client tenancy-service, docs/adr/0034); any other caller, a user included, gets 403',
    params: tenantParams,
    body: createRemovalBody,
    responses: { 204: { description: 'Reserved' } },
    authenticated: true,
    problems: [401, 403, 409],
  },
] as const satisfies readonly ApiOperation[];
