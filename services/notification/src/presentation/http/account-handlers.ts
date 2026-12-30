// Presentation layer: what a signed-in user asks for about their own account (docs/adr/0050). The user
// is the token's subject, never a value of the request; no permission of a tenant is involved.
import { callingService, principalOf } from '@workspace/auth';
import { HttpProblem, type OperationHandlers } from '@workspace/http';
import type { Logger } from '@workspace/logger';
import {
  NoAddressForResetError,
  PasswordResetLimitError,
  PasswordResetUnavailableError,
  type PasswordResetEmails,
} from '../../application/password-reset-emails.ts';
import type { accountOperations } from './operations.ts';

export function accountHandlers(
  resets: PasswordResetEmails,
  logger: Logger,
): OperationHandlers<typeof accountOperations> {
  /** The answer to a refused or failed request; anything unknown stays what it is. */
  function refusal(error: unknown): unknown {
    if (error instanceof NoAddressForResetError) {
      return new HttpProblem(422, { detail: error.message });
    }
    if (error instanceof PasswordResetLimitError) {
      return new HttpProblem(429, {
        detail: error.message,
        ...(error.limit === 'daily-limit' ? { code: 'daily-limit' } : {}),
      });
    }
    if (error instanceof PasswordResetUnavailableError) {
      const cause: unknown = error.cause;
      // The kind of failure only: no address and no user (docs/adr/0021).
      logger.warn(
        { error: cause instanceof Error ? cause.name : 'unknown' },
        'password reset email not sent',
      );
      return new HttpProblem(503, { detail: error.message });
    }
    return error;
  }

  return {
    requestPasswordResetEmail: async ({ body }, _request, response) => {
      const principal = principalOf(response);
      // A service has no password to reset.
      if (callingService(principal) !== undefined) throw new HttpProblem(403);
      await resets
        .request({
          subject: principal.subject,
          hasVerifiedEmail: principal.email !== undefined,
          locale: body.locale,
        })
        .catch((error: unknown) => {
          throw refusal(error);
        });
      response.status(204).end();
    },
  };
}
