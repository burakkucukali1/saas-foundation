import 'server-only';
import { ApiError, createApiClient } from '@workspace/web-core';
import { webRuntime } from './runtime.ts';

/**
 * Ends the subscription the link of an email names (docs/adr/0069). Without a user's token: the link's
 * own token, signed by the notification service, says whose subscription it is. False for a link that
 * is not valid or has expired.
 */
export async function unsubscribeWithLink(token: string): Promise<boolean> {
  const { config } = await webRuntime();
  try {
    await createApiClient({ baseUrl: config.notificationUrl }).request('POST', '/unsubscribes', {
      body: { token },
    });
    return true;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 400 || error.status === 422)) return false;
    throw error;
  }
}
