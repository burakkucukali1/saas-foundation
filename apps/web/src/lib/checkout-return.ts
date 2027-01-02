// After a purchase the browser is often back before the provider's webhook, so the sidebar's offer to
// upgrade would be out of date for as long as its answer is kept (docs/adr/0051). The tab remembers
// that it left for the checkout; once it is back, the offer is asked for again for a short while.

const KEY = 'checkout';
/** How long after the return the offer is asked for again. */
export const RETURN_WINDOW_MS = 60_000;

export interface CheckoutReturn {
  /** The browser leaves for the checkout of this workspace. */
  leave(tenantSlug: string): void;
  /** Whether the browser came back from this workspace's checkout moments ago. */
  isRecent(tenantSlug: string): boolean;
}

/** `storage` outlives the visit to the provider: the tab's session storage. */
export function checkoutReturn(
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  clock: () => number,
): CheckoutReturn {
  let back: { readonly tenantSlug: string | null; readonly at: number } | undefined;

  /** What the page before this one left, read once: a later page load is no return. */
  function takeReturn(): { readonly tenantSlug: string | null; readonly at: number } {
    try {
      const tenantSlug = storage().getItem(KEY);
      storage().removeItem(KEY);
      return { tenantSlug, at: clock() };
    } catch {
      // A browser that refuses storage: the offer follows when its answer is out of date.
      return { tenantSlug: null, at: clock() };
    }
  }

  return {
    leave(tenantSlug) {
      try {
        storage().setItem(KEY, tenantSlug);
      } catch {
        // As above; buying goes on.
      }
    },
    isRecent(tenantSlug) {
      back ??= takeReturn();
      return back.tenantSlug === tenantSlug && clock() - back.at < RETURN_WINDOW_MS;
    },
  };
}

/** The browser tab's own. */
export const tabCheckoutReturn = checkoutReturn(() => window.sessionStorage, Date.now);
