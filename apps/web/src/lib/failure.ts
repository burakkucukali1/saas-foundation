import { ApiError } from '@workspace/web-core';

// What went wrong with a request, as a message key of `errors.reasons` (docs/adr/0049). Kept out of
// the toast helper so it can be tested without a browser.

/** The problem codes of the services this app has words for, and the reason each one is. */
const CODES = {
  'plan-limit': 'planLimit',
  'daily-limit': 'dailyLimit',
  'already-invited': 'alreadyInvited',
  'role-not-allowed': 'roleDenied',
  'role-gone': 'roleGone',
  'last-owner': 'lastOwner',
  'name-taken': 'nameTaken',
  'slug-taken': 'slugTaken',
  'has-tenant': 'hasTenant',
} as const;

const STATUSES = {
  401: 'signedOut',
  403: 'denied',
  404: 'notFound',
  409: 'conflict',
  422: 'invalid',
  429: 'tooMany',
} as const;

export type FailureReason =
  | (typeof CODES)[keyof typeof CODES]
  | (typeof STATUSES)[keyof typeof STATUSES]
  /** A service did not answer, or not as expected. */
  | 'unavailable'
  /** No answer reached the browser: no connection, or too slow. */
  | 'offline';

export function failureReason(error: unknown): FailureReason {
  if (!(error instanceof ApiError)) return 'offline';
  const code = error.problem?.code;
  for (const [known, reason] of Object.entries(CODES)) {
    if (code === known) return reason;
  }
  for (const [status, reason] of Object.entries(STATUSES)) {
    if (error.status === Number(status)) return reason;
  }
  return 'unavailable';
}

/** Whether the reason is a limit the user can do something about: a warning, not an error. */
export function isLimit(reason: FailureReason): boolean {
  return reason === 'planLimit' || reason === 'dailyLimit';
}
