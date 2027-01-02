import type { ReadersAmong } from '../../src/application/notifications.ts';
import { unsubscribeLinks } from '../../src/application/unsubscribe.ts';
import { hmacUnsubscribeTokens } from '../../src/infrastructure/unsubscribe-tokens.ts';

/** Signs the tests' links (fictional secret). */
export const testTokens = hmacUnsubscribeTokens('fictional-unsubscribe-secret-0123456789');
export const WEB_APP = 'http://localhost:3000';
export const links = unsubscribeLinks({ tokens: testTokens, webAppOrigin: WEB_APP });

/** An access service where everyone may read the notifications. */
export const everyoneReads: ReadersAmong = (_tenantId, subjects) =>
  Promise.resolve(new Set(subjects));
