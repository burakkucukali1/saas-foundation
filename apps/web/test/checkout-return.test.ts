import { describe, expect, it } from 'vitest';
import { checkoutReturn, RETURN_WINDOW_MS } from '../src/lib/checkout-return.ts';

// One tab: its storage outlives a page, and every page load starts the code anew.
function tab() {
  const stored = new Map<string, string>();
  const clock = { now: 1_000 };
  const page = () =>
    checkoutReturn(
      () => ({
        getItem: (key) => stored.get(key) ?? null,
        setItem: (key, value) => void stored.set(key, value),
        removeItem: (key) => void stored.delete(key),
      }),
      () => clock.now,
    );
  return { page, clock };
}

describe('the return from the checkout', () => {
  it('is recent for a minute, for the workspace that was paid for only', () => {
    const { page, clock } = tab();
    page().leave('north');
    // However long the payment took.
    clock.now += 20 * 60_000;
    const back = page();
    expect(back.isRecent('north')).toBe(true);
    expect(back.isRecent('south')).toBe(false);
    clock.now += RETURN_WINDOW_MS - 1;
    expect(back.isRecent('north')).toBe(true);
    clock.now += 1;
    expect(back.isRecent('north')).toBe(false);
  });

  it('is not recent before the browser leaves, nor on a later page load', () => {
    const { page } = tab();
    const first = page();
    expect(first.isRecent('north')).toBe(false);
    first.leave('north');
    expect(first.isRecent('north')).toBe(false);
    expect(page().isRecent('north')).toBe(true);
    expect(page().isRecent('north')).toBe(false);
  });

  it('does without a storage that the browser refuses', () => {
    const refused = checkoutReturn(
      () => {
        throw new Error('refused');
      },
      () => 0,
    );
    expect(() => {
      refused.leave('north');
    }).not.toThrow();
    expect(refused.isRecent('north')).toBe(false);
  });
});
