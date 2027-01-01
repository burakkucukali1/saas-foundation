// Presentation layer: invitations (docs/adr/0035). For the tenant's invitations,
// authorizeOperations has already checked the caller's permission in the tenant of the path; to
// accept one, the caller needs none, only the link's token and the address it went to.
import { principalOf } from '@workspace/auth';
import { bindRequestTenant, type OperationHandlers } from '@workspace/http';
import type { Logger } from '@workspace/logger';
import type { z } from 'zod';
import type { InvitationUseCases } from '../../application/invitations.ts';
import type { PendingInvitation } from '../../domain/invitation.ts';
import { correlationId, mapped, tokenOf } from './member-handlers.ts';
import type { acceptOperations, invitationOperations, invitationSchema } from './operations.ts';

function invitationJson(invitation: PendingInvitation): z.input<typeof invitationSchema> {
  return {
    id: invitation.id,
    email: invitation.email,
    invitedBy: invitation.invitedBy,
    createdAt: invitation.createdAt.toISOString(),
    expiresAt: invitation.expiresAt.toISOString(),
    ...(invitation.role === undefined ? {} : { role: invitation.role }),
  };
}

export function invitationHandlers(
  invitations: InvitationUseCases,
  logger: Logger,
): OperationHandlers<typeof invitationOperations> {
  return {
    listInvitations: async ({ params }, _request, response) => {
      bindRequestTenant(params.tenantId);
      const items = await invitations.list(params.tenantId);
      response.json({ items: items.map(invitationJson) });
    },
    createInvitation: async ({ params, body }, request, response) => {
      bindRequestTenant(params.tenantId);
      const invitation = await mapped(
        invitations.invite(
          tokenOf(request),
          params.tenantId,
          principalOf(response).subject,
          body,
          correlationId(),
        ),
        logger,
      );
      response.status(201).json(invitationJson(invitation));
    },
    resendInvitation: async ({ params, body }, request, response) => {
      bindRequestTenant(params.tenantId);
      const invitation = await mapped(
        invitations.resend(
          tokenOf(request),
          params.tenantId,
          params.invitationId,
          principalOf(response).subject,
          body.locale,
          correlationId(),
        ),
        logger,
      );
      response.status(201).json(invitationJson(invitation));
    },
    revokeInvitation: async ({ params }, _request, response) => {
      bindRequestTenant(params.tenantId);
      await mapped(
        invitations.revoke(
          params.tenantId,
          params.invitationId,
          principalOf(response).subject,
          correlationId(),
        ),
        logger,
      );
      response.status(204).end();
    },
  };
}

export function acceptHandlers(
  invitations: InvitationUseCases,
  logger: Logger,
): OperationHandlers<typeof acceptOperations> {
  return {
    acceptInvitation: async ({ body }, _request, response) => {
      // The address only when Keycloak verified it (email_verified).
      const { subject, email } = principalOf(response);
      const tenant = await mapped(
        invitations.accept(
          email === undefined ? { subject } : { subject, email },
          body.token,
          correlationId(),
        ),
        logger,
      );
      bindRequestTenant(tenant.id);
      response.json({ id: tenant.id, slug: tenant.slug, name: tenant.name });
    },
  };
}
