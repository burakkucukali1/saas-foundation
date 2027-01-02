// Presentation layer: translates HTTP to use cases and back. registerOperations has already parsed
// params, query and body with the schemas in operations.ts, the same ones openapi.json publishes.
// The caller is the verified access token's subject (requireAuthentication), never a request value.
import { randomUUID } from 'node:crypto';
import { principalOf, requireCallingService } from '@workspace/auth';
import {
  DEFAULT_LOCALE,
  NOTIFIER_SERVICE,
  SYSTEM_ROLE_KEYS,
  SYSTEM_ROLES,
} from '@workspace/contracts';
import { getRequestContext, HttpProblem, type OperationHandlers } from '@workspace/http';
import type { z } from 'zod';
import {
  AccessConflictError,
  AccessDeniedError,
  NotFoundError,
  type AccessUseCases,
  type RoleView,
} from '../../application/access.ts';
import { AccessRuleError, type Assignment, type Scope } from '../../domain/access.ts';
import type {
  accessOperations,
  assignmentSchema,
  createAssignmentBody,
  roleSchema,
} from './operations.ts';

function roleJson(role: RoleView): z.input<typeof roleSchema> {
  return {
    id: role.id,
    key: role.key,
    names: { ...role.names },
    name: role.names[DEFAULT_LOCALE] ?? role.key,
    permissions: [...role.permissions],
    unknownPermissions: [...role.unknownPermissions],
    createdAt: role.createdAt.toISOString(),
  };
}

function assignmentJson(assignment: Assignment): z.input<typeof assignmentSchema> {
  const { scope } = assignment;
  return {
    id: assignment.id,
    subject: assignment.subject,
    role: assignment.role,
    ...(scope.kind === 'resource' ? { resource: { type: scope.type, id: scope.id } } : {}),
    createdAt: assignment.createdAt.toISOString(),
  };
}

function scopeOf(resource: z.output<typeof createAssignmentBody>['resource']): Scope {
  return resource === undefined
    ? { kind: 'tenant' }
    : { kind: 'resource', type: resource.type, id: resource.id };
}

/** Maps errors of the inner layers to problem responses; anything else stays a 500. */
function toHttpProblem(error: unknown): unknown {
  if (error instanceof AccessDeniedError) return new HttpProblem(403);
  if (error instanceof NotFoundError) return new HttpProblem(404);
  if (error instanceof AccessConflictError) {
    return new HttpProblem(409, {
      detail: error.message,
      ...(error.reason === undefined ? {} : { code: error.reason }),
    });
  }
  if (error instanceof AccessRuleError) return new HttpProblem(422, { detail: error.message });
  return error;
}

async function mapped<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw toHttpProblem(error);
  }
}

/** The request id (x-request-id) correlates the request with the events it causes. */
function correlationId(): string {
  return getRequestContext()?.requestId ?? randomUUID();
}

const systemRoles = SYSTEM_ROLE_KEYS.map((key) => ({
  key,
  names: { ...SYSTEM_ROLES[key].names },
  description: SYSTEM_ROLES[key].description,
  permissions: [...SYSTEM_ROLES[key].permissions],
}));

export function accessHandlers(access: AccessUseCases): OperationHandlers<typeof accessOperations> {
  return {
    decide: async ({ params, body }, _request, response) => {
      const allowed = await access.decide(principalOf(response).subject, params.tenantId, body);
      response.json({ allowed });
    },
    listMyPermissions: async ({ params }, _request, response) => {
      const permissions = await access.permissionsOf(
        principalOf(response).subject,
        params.tenantId,
      );
      response.json({ permissions: [...permissions] });
    },
    listRoles: async ({ params }, _request, response) => {
      const roles = await mapped(access.listRoles(principalOf(response).subject, params.tenantId));
      response.json({
        systemRoles,
        items: roles.items.map(roleJson),
        permissions: roles.permissions,
      });
    },
    createRole: async ({ params, body }, _request, response) => {
      const role = await mapped(
        access.createRole(principalOf(response).subject, params.tenantId, body, correlationId()),
      );
      response
        .status(201)
        .location(`/v1/tenants/${params.tenantId}/roles/${role.id}`)
        .json(roleJson(role));
    },
    updateRole: async ({ params, body }, _request, response) => {
      const role = await mapped(
        access.updateRole(
          principalOf(response).subject,
          params.tenantId,
          params.roleId,
          body,
          correlationId(),
        ),
      );
      response.json(roleJson(role));
    },
    deleteRole: async ({ params }, _request, response) => {
      await mapped(
        access.deleteRole(
          principalOf(response).subject,
          params.tenantId,
          params.roleId,
          correlationId(),
        ),
      );
      response.status(204).end();
    },
    listAssignments: async ({ params, query }, _request, response) => {
      const page = await mapped(
        access.listAssignments(
          principalOf(response).subject,
          params.tenantId,
          query.subject === undefined
            ? { limit: query.limit }
            : { subject: query.subject, limit: query.limit },
        ),
      );
      response.json({ items: page.items.map(assignmentJson), hasMore: page.hasMore });
    },
    createAssignment: async ({ params, body }, _request, response) => {
      const assignment = await mapped(
        access.createAssignment(
          principalOf(response).subject,
          params.tenantId,
          { subject: body.subject, role: body.role, scope: scopeOf(body.resource) },
          correlationId(),
        ),
      );
      response
        .status(201)
        .location(`/v1/tenants/${params.tenantId}/assignments/${assignment.id}`)
        .json(assignmentJson(assignment));
    },
    checkAssignment: async ({ params, body }, _request, response) => {
      await mapped(
        access.checkAssignment(principalOf(response).subject, params.tenantId, body.role),
      );
      response.status(204).end();
    },
    deleteAssignment: async ({ params }, _request, response) => {
      await mapped(
        access.deleteAssignment(
          principalOf(response).subject,
          params.tenantId,
          params.assignmentId,
          correlationId(),
        ),
      );
      response.status(204).end();
    },
    listPermittedSubjects: async ({ params, body }, _request, response) => {
      requireCallingService(response, NOTIFIER_SERVICE);
      const subjects = await access.permittedSubjects(
        params.tenantId,
        body.permission,
        body.subjects,
      );
      response.json({ subjects: [...subjects] });
    },
    createRemoval: async ({ params, body }, _request, response) => {
      // The tenancy service's own token only (docs/adr/0034): it picks the version.
      requireCallingService(response, 'tenancy');
      await mapped(access.beginMemberRemoval(params.tenantId, body.subject, body.version));
      response.status(204).end();
    },
  };
}
