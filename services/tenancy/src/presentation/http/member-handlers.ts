// Presentation layer: the member API (docs/adr/0024). authorizeOperations has already checked the
// caller's permission in the tenant of the path; registerOperations has parsed the input.
import { randomUUID } from 'node:crypto';
import { bearerToken, principalOf } from '@workspace/auth';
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
  InvitationBudgetError,
  InvitationForAnotherAddressError,
  InvitationInvalidError,
  InvitationNotFoundError,
  InvitedAlreadyError,
} from '../../application/invitations.ts';
import {
  MemberHoldsRolesError,
  MemberLimitError,
  MemberNotFoundError,
  MembersForbiddenError,
  MembersUnavailableError,
  RoleNotAllowedError,
  RoleNotFoundError,
  type ListedMember,
  type MemberUseCases,
} from '../../application/members.ts';
import { TenantAccessDeniedError } from '../../application/tenants.ts';
import type { listedMemberSchema, memberOperations } from './operations.ts';

function memberJson(member: ListedMember): z.input<typeof listedMemberSchema> {
  return {
    subject: member.subject,
    since: member.since.toISOString(),
    ...(member.name === undefined ? {} : { name: member.name }),
    ...(member.email === undefined ? {} : { email: member.email }),
  };
}

/** Maps errors of the inner layers to problem responses; anything else stays a 500. */
function toHttpProblem(error: unknown, logger: Logger): unknown {
  if (error instanceof TenantAccessDeniedError) return new HttpProblem(403);
  if (error instanceof MembersForbiddenError || error instanceof InvitationForAnotherAddressError) {
    return new HttpProblem(403, { detail: error.message });
  }
  if (error instanceof RoleNotAllowedError) {
    return new HttpProblem(403, { detail: error.message, code: 'role-not-allowed' });
  }
  if (error instanceof RoleNotFoundError) {
    return new HttpProblem(409, { detail: error.message, code: 'role-gone' });
  }
  if (error instanceof MemberNotFoundError || error instanceof InvitationNotFoundError) {
    return new HttpProblem(404);
  }
  if (error instanceof InvitationInvalidError) {
    return new HttpProblem(404, { detail: error.message });
  }
  if (error instanceof InvitedAlreadyError) {
    return new HttpProblem(409, { detail: error.message, code: 'already-invited' });
  }
  if (error instanceof InvitationBudgetError) {
    return new HttpProblem(409, { detail: error.message, code: 'daily-limit' });
  }
  if (error instanceof MemberLimitError) {
    return new HttpProblem(409, { detail: error.message, code: 'plan-limit' });
  }
  if (error instanceof MemberHoldsRolesError) {
    return new HttpProblem(409, { detail: error.message });
  }
  if (error instanceof MembersUnavailableError) {
    logger.warn({ reason: error.message }, 'member operation without an answer');
    return new HttpProblem(503);
  }
  return error;
}

/** Runs the work and maps the inner layers' errors to problem responses. */
export async function mapped<T>(work: Promise<T>, logger: Logger): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw toHttpProblem(error, logger);
  }
}

/** The request id (x-request-id) correlates the request with the events it causes. */
export function correlationId(): string {
  return getRequestContext()?.requestId ?? randomUUID();
}

/** The caller's token, already verified (requireAuthentication); forwarded to the services asked. */
export function tokenOf(request: Request): string {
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
      const { subject } = principalOf(response);
      const items = await mapped(members.list(params.tenantId, subject), logger);
      response.json({ items: items.map(memberJson) });
    },
    removeMember: async ({ params }, _request, response) => {
      bindRequestTenant(params.tenantId);
      const { subject: caller } = principalOf(response);
      await mapped(
        members.remove(params.tenantId, params.subject, caller, correlationId()),
        logger,
      );
      response.status(204).end();
    },
  };
}
