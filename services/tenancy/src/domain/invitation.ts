// Domain: an invitation to a tenant by email (docs/adr/0035). Pure values and functions; no I/O.
import { plainText } from './text.ts';

/** How long an invitation can be accepted. */
export const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How many invitations a tenant may make in a day by default, withdrawn ones included (docs/adr/0035,
 * 0039): each sends an email, so withdrawing and inviting again cannot send without end, whatever
 * the plan. The service's setting `INVITATIONS_PER_DAY` changes it.
 */
export const INVITATIONS_PER_DAY = 20;
export const INVITATION_BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The languages an invitation's email is written in: the web app's, and the notification service's. */
export const INVITATION_LOCALES = ['en', 'de', 'tr'] as const;
export type InvitationLocale = (typeof INVITATION_LOCALES)[number];

/**
 * An invitation's token is `<tenant id>.<secret>`: the tenant tells in which tenant's rows to look
 * (row-level security, docs/adr/0010), the secret (32 random bytes, base64url) proves the link.
 * Only the secret's hash is stored.
 */
const TOKEN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;

export interface InvitationToken {
  readonly tenantId: string;
  readonly secret: string;
}

/** The token's parts, or undefined for anything that is not a token. */
export function parseInvitationToken(token: string): InvitationToken | undefined {
  const match = TOKEN.exec(token);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { tenantId: match[1], secret: match[2] };
}

export function formatInvitationToken(token: InvitationToken): string {
  return `${token.tenantId}.${token.secret}`;
}

/** Addresses are compared in lowercase: Keycloak keeps them so. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** The most characters of a tenant's name an email carries, as the notification service allows. */
export const EMAIL_TENANT_NAME_MAX = 200;

/**
 * The tenant's name as an email may carry it. A tenant's name may hold control characters and
 * invisible format characters (bidirectional overrides, zero-width spaces), which have no place in
 * an email subject; the notification service refuses the first, and the second could disguise it.
 */
export function emailTenantName(name: string): string {
  const short = plainText(name, EMAIL_TENANT_NAME_MAX);
  return short === '' ? '-' : short;
}

/**
 * The role an invitation offers: a system role by key, or a role of the tenant by id. The access
 * service owns roles; tenancy only carries the reference (docs/adr/0052).
 */
export type InvitedRole =
  | { readonly kind: 'system'; readonly key: string }
  | { readonly kind: 'tenant'; readonly roleId: string };

/** An open invitation: neither accepted nor withdrawn, and not expired. */
export interface PendingInvitation {
  readonly id: string;
  readonly email: string;
  readonly invitedBy: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  /** Absent: whoever accepts joins without a role. */
  readonly role?: InvitedRole;
}
