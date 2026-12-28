// Presentation layer: the operations only the tenancy service may call (docs/adr/0034, 0035). Each
// checks the calling service first; the body was parsed with the schemas in operations.ts.
import { requireCallingService } from '@workspace/auth';
import { HttpProblem, type OperationHandlers } from '@workspace/http';
import type { Logger } from '@workspace/logger';
import {
  EmailUnavailableError,
  type InvitationEmails,
} from '../../application/invitation-emails.ts';
import type { serviceOperations } from './operations.ts';

export function serviceHandlers(
  invitations: InvitationEmails,
  logger: Logger,
): OperationHandlers<typeof serviceOperations> {
  return {
    sendInvitationEmail: async ({ params, body }, _request, response) => {
      requireCallingService(response, 'tenancy');
      try {
        await invitations.send({ ...body, expiresAt: new Date(body.expiresAt) });
      } catch (error) {
        if (!(error instanceof EmailUnavailableError)) throw error;
        // The kind of failure only: no address, no link (docs/adr/0021).
        const cause: unknown = error.cause;
        logger.warn(
          { tenantId: params.tenantId, error: cause instanceof Error ? cause.name : 'unknown' },
          'invitation email not sent',
        );
        throw new HttpProblem(503, { detail: error.message });
      }
      response.status(204).end();
    },
  };
}
