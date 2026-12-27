// Presentation layer: the member API (docs/adr/0024). authorizeOperations has already checked the
// caller's permission in the tenant of the path; registerOperations has parsed the input.
import { randomUUID } from 'node:crypto';
import { bearerToken } from '@workspace/auth';
import {
  bindRequestTenant,
  getRequestContext,
  HttpProblem,
  type OperationHandlers,
} from '@workspace/http';
import type { Logger } from '@workspace/logger';
import type { Request } from 'express';
import type { z } from 'zod';
import {
  MemberExistsError,
  MemberHoldsRolesError,
  MemberLimitError,
  MemberNotFoundError,
  MembersForbiddenError,
  MembersUnavailableError,
  type Member,
  type MemberUseCases,
} from '../../application/members.ts';
import { TenantAccessDeniedError } from '../../application/tenants.ts';
import type { memberOperations, memberSchema } from './operations.ts';

function memberJson(member: Member): z.input<typeof memberSchema> {
  return { subject: member.subject, since: member.since.toISOString() };
}

/** Maps errors of the inner layers to problem responses; anything else stays a 500. */
function toHttpProblem(error: unknown, logger: Logger): unknown {
  if (error instanceof TenantAccessDeniedError) return new HttpProblem(403);
  if (error instanceof MembersForbiddenError)
    return new HttpProblem(403, { detail: error.message });
  if (error instanceof MemberNotFoundError) return new HttpProblem(404);
  if (
    error instanceof MemberExistsError ||
    error instanceof MemberLimitError ||
    error instanceof MemberHoldsRolesError
  ) {
    return new HttpProblem(409, { detail: error.message });
  }
  if (error instanceof MembersUnavailableError) {
    logger.warn({ reason: error.message }, 'member operation without an answer');
    return new HttpProblem(503);
  }
  return error;
}

async function mapped<T>(work: Promise<T>, logger: Logger): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw toHttpProblem(error, logger);
  }
}

/** The request id (x-request-id) correlates the request with the events it causes. */
function correlationId(): string {
  return getRequestContext()?.requestId ?? randomUUID();
}

/** The caller's token, already verified (requireAuthentication); forwarded to the services asked. */
function tokenOf(request: Request): string {
  const token = bearerToken(request.get('authorization'));
  if (token === undefined) throw new Error('Member route without a bearer token.');
  return token;
}

export function memberHandlers(
  members: MemberUseCases,
  logger: Logger,
): OperationHandlers<typeof memberOperations> {
  return {
    listMembers: async ({ params }, _request, response) => {
      bindRequestTenant(params.tenantId);
      const items = await members.list(params.tenantId);
      response.json({ items: items.map(memberJson) });
    },
    addMember: async ({ params, body }, request, response) => {
      bindRequestTenant(params.tenantId);
      const member = await mapped(
        members.add(tokenOf(request), params.tenantId, body.subject, correlationId()),
        logger,
      );
      response.status(201).json(memberJson(member));
    },
    removeMember: async ({ params }, request, response) => {
      bindRequestTenant(params.tenantId);
      await mapped(
        members.remove(tokenOf(request), params.tenantId, params.subject, correlationId()),
        logger,
      );
      response.status(204).end();
    },
  };
}
