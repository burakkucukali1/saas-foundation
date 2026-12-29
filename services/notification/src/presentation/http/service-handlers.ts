// Presentation layer: the operations only the tenancy service may call (docs/adr/0034, 0035, 0039).
// Each checks the calling service first; the body was parsed with the schemas in operations.ts.
import { requireCallingService } from '@workspace/auth';
import { HttpProblem, type OperationHandlers } from '@workspace/http';
import type { Logger } from '@workspace/logger';
import {
  EmailUnavailableError,
  type InvitationEmails,
} from '../../application/invitation-emails.ts';
import type { SystemEmails } from '../../application/system-emails.ts';
import type { serviceOperations } from './operations.ts';

export interface ServiceEmails {
  readonly invitations: InvitationEmails;
  readonly system: SystemEmails;
}

export function serviceHandlers(
  emails: ServiceEmails,
  logger: Logger,
): OperationHandlers<typeof serviceOperations> {
  /** Sends, or answers 503 and logs the kind of failure only: no address, no link (docs/adr/0021). */
  async function sent(tenantId: string, what: string, send: () => Promise<void>): Promise<void> {
    try {
      await send();
    } catch (error) {
      if (!(error instanceof EmailUnavailableError)) throw error;
      const cause: unknown = error.cause;
      logger.warn({ tenantId, error: cause instanceof Error ? cause.name : 'unknown' }, what);
      throw new HttpProblem(503, { detail: error.message });
    }
  }

  return {
    sendInvitationEmail: async ({ params, body }, _request, response) => {
      requireCallingService(response, 'tenancy');
      await sent(params.tenantId, 'invitation email not sent', () =>
        emails.invitations.send({
          ...body,
          tenantId: params.tenantId,
          expiresAt: new Date(body.expiresAt),
        }),
      );
      response.status(204).end();
    },
    sendWelcomeEmail: async ({ params, body }, _request, response) => {
      requireCallingService(response, 'tenancy');
      const { to, locale, tenantName } = body;
      await emails.system.queue({
        tenantId: params.tenantId,
        to,
        locale,
        email: { kind: 'welcome', params: { tenantName } },
      });
      response.status(204).end();
    },
  };
}
