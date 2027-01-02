// Application layer: the link in a notification email that ends the subscription without a sign-in
// (docs/adr/0069). Whoever has the email may stop the emails, and nothing else.

/** Whose subscription a link ends, and in which tenant. */
export interface UnsubscribeClaim {
  readonly tenantId: string;
  readonly subject: string;
}

/** Port: signed tokens for a claim. One implementation, with HMAC, which the tests use too. */
export interface UnsubscribeTokens {
  /** The same claim and time give the same token: a retried email must not change. */
  issue(claim: UnsubscribeClaim, expiresAt: Date): string;
  /** Undefined for a token this service did not sign, or that has expired. */
  read(token: string, now: Date): UnsubscribeClaim | undefined;
}

/** Port: where the subscriptions are; the notification store. */
export interface Subscriptions {
  unsubscribe(tenantId: string, subject: string): Promise<boolean>;
}

/** The links of one email: the page a person opens, and the address a mail client posts to. */
export interface UnsubscribeLinks {
  readonly page: string;
  readonly oneClick: string;
}

/** Longer than the 30 days a link must work at least (US CAN-SPAM). */
export const LINK_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

/** The link is not one of ours, or too old. */
export class UnsubscribeLinkError extends Error {
  constructor() {
    super('The link is not valid or has expired.');
    this.name = 'UnsubscribeLinkError';
  }
}

export function unsubscribeLinks(options: {
  readonly tokens: UnsubscribeTokens;
  /** The web app's origin, such as `https://app.example.com`. */
  readonly webAppOrigin: string;
}): (claim: UnsubscribeClaim, sentFor: Date) => UnsubscribeLinks {
  return (claim, sentFor) => {
    const token = options.tokens.issue(claim, new Date(sentFor.getTime() + LINK_LIFETIME_MS));
    const url = (path: string): string =>
      `${options.webAppOrigin}${path}?token=${encodeURIComponent(token)}`;
    return { page: url('/unsubscribe'), oneClick: url('/api/unsubscribe') };
  };
}

/** Ends the subscription a link names; again changes nothing. Throws UnsubscribeLinkError. */
export function unsubscribeByLink(dependencies: {
  readonly tokens: UnsubscribeTokens;
  readonly store: Subscriptions;
  readonly clock: () => Date;
}): (token: string) => Promise<void> {
  return async (token) => {
    const claim = dependencies.tokens.read(token, dependencies.clock());
    if (claim === undefined) throw new UnsubscribeLinkError();
    await dependencies.store.unsubscribe(claim.tenantId, claim.subject);
  };
}
