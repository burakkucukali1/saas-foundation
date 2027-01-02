// The handlers of the links in emails (docs/adr/0069): no access token, the link's own token decides.
import { HttpProblem, type OperationHandlers } from '@workspace/http';
import { UnsubscribeLinkError } from '../../application/unsubscribe.ts';
import type { linkOperations } from './operations.ts';

export function linkHandlers(
  unsubscribe: (token: string) => Promise<void>,
): OperationHandlers<typeof linkOperations> {
  return {
    unsubscribeByLink: async ({ body }, _request, response) => {
      await unsubscribe(body.token).catch((error: unknown) => {
        if (error instanceof UnsubscribeLinkError) {
          throw new HttpProblem(422, { detail: error.message });
        }
        throw error;
      });
      response.status(204).end();
    },
  };
}
