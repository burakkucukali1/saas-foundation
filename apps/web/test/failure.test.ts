import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ApiError } from '@workspace/web-core';
import { describe, expect, it } from 'vitest';
import { failureReason, isLimit } from '../src/lib/failure.ts';

const messages = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '..', 'messages', 'en.json'), 'utf8'),
) as { errors: { reasons: Record<string, string> } };

describe('why a request failed', () => {
  it.each([
    [401, 'signedOut'],
    [403, 'denied'],
    [404, 'notFound'],
    [409, 'conflict'],
    [422, 'invalid'],
    [429, 'tooMany'],
    [500, 'unavailable'],
    [502, 'unavailable'],
  ])('reads status %d as %s, and has words for it', (status, reason) => {
    expect(failureReason(new ApiError(status))).toBe(reason);
    expect(messages.errors.reasons[reason]).toBeTruthy();
  });

  it.each([
    ['plan-limit', 'planLimit'],
    ['daily-limit', 'dailyLimit'],
    ['already-invited', 'alreadyInvited'],
    ['role-not-allowed', 'roleDenied'],
    ['role-gone', 'roleGone'],
    ['last-owner', 'lastOwner'],
    ['name-taken', 'nameTaken'],
    ['slug-taken', 'slugTaken'],
    ['has-tenant', 'hasTenant'],
  ])('reads the code %s before the status, and has words for it', (code, reason) => {
    expect(failureReason(new ApiError(409, { code }))).toBe(reason);
    expect(messages.errors.reasons[reason]).toBeTruthy();
  });

  it('falls back to the status for a code it does not know', () => {
    expect(failureReason(new ApiError(409, { code: 'something-new' }))).toBe('conflict');
  });

  it('reads anything but an answer as no connection', () => {
    expect(failureReason(new TypeError('Failed to fetch'))).toBe('offline');
    expect(failureReason(new DOMException('slow', 'TimeoutError'))).toBe('offline');
    expect(messages.errors.reasons['offline']).toBeTruthy();
  });

  it('warns about limits only', () => {
    expect(isLimit('planLimit')).toBe(true);
    expect(isLimit('dailyLimit')).toBe(true);
    expect(isLimit('conflict')).toBe(false);
  });
});
