// Application layer: inviting someone to a tenant by email (docs/adr/0035). It replaces adding a
// user by their id: a member with tenancy.members.manage invites an address, the tenancy service has
// the notification service email a single-use link, and the user who signs in with that verified
// address accepts it and becomes a member. The invitation can offer a role (docs/adr/0052): the access
// service says whether the inviter may give it, and gives it, checked again, once the user joined.
import {
  emailTenantName,
  formatInvitationToken,
  INVITATION_LIFETIME_MS,
  normalizeEmail,
  parseInvitationToken,
  type InvitationLocale,
  type InvitedRole,
  type PendingInvitation,
} from '../domain/invitation.ts';
import type { Tenant } from '../domain/tenant.ts';
import { MemberLimitError, MembersUnavailableError, type MemberChecks } from './members.ts';
import { TenantAccessDeniedError } from './tenants.ts';

export interface NewInvitation {
  readonly email: string;
  readonly tokenHash: Uint8Array;
  readonly invitedBy: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly role?: InvitedRole;
}

export type CreateResult =
  | { readonly status: 'created'; readonly id: string; readonly tenantName: string }
  | { readonly status: 'limit' }
  | { readonly status: 'budget' }
  | { readonly status: 'invited' }
  | { readonly status: 'gone' }
  | { readonly status: 'inactive' };

/** The user who accepts: their subject, and their address when Keycloak verified it. */
export interface Acceptor {
  readonly subject: string;
  readonly email?: string;
}

export type AcceptResult =
  | { readonly status: 'accepted'; readonly tenant: Tenant }
  | { readonly status: 'member'; readonly tenant: Tenant }
  | { readonly status: 'invalid' }
  | { readonly status: 'other-address' };

/** Port: a tenant's invitations, each change with its event in one transaction. */
export interface InvitationStore {
  /** The open, unexpired invitations, newest first. */
  list(tenantId: string, now: Date): Promise<PendingInvitation[]>;
  /**
   * Stores the invitation and writes `invitation.created`, unless the members and the open
   * invitations fill the plan's `limit` ('limit'; null is no limit), the tenant made
   * INVITATIONS_PER_DAY invitations in the last day ('budget'), the address has an open one
   * ('invited'), or the tenant is not active. Under the tenant row's lock, as additions were.
   *
   * With `replaces`, the open invitation of that id is withdrawn in the same transaction and gives
   * its seat and address to the new one ('gone' when there is none); on any other result than
   * 'created' it stays as it was.
   */
  create(
    tenantId: string,
    invitation: NewInvitation,
    limit: number | null,
    correlationId: string,
    replaces?: string,
  ): Promise<CreateResult>;
  /**
   * Withdraws an open, unexpired invitation and writes `invitation.revoked`; false when there is
   * none (an expired one holds no seat and its link works no more).
   */
  revoke(
    tenantId: string,
    id: string,
    by: string,
    reason: 'withdrawn' | 'not-sent',
    correlationId: string,
    at: Date,
  ): Promise<boolean>;
  /**
   * Accepts the open, unexpired invitation of `tokenHash` for an acceptor with its address: makes
   * them a member (with `member.added`, which carries the role offered and who offered it) and writes `invitation.accepted`. 'member' when they were
   * one already (the invitation is used up all the same, and gives no role); 'other-address' leaves it open.
   */
  accept(
    tenantId: string,
    tokenHash: Uint8Array,
    acceptor: Required<Acceptor>,
    correlationId: string,
    at: Date,
  ): Promise<AcceptResult>;
}

/** Port: the invitation's secrets. Random, and stored only as their hash. */
export interface InvitationSecrets {
  create(): string;
  hash(secret: string): Uint8Array;
}

export interface InvitationEmail {
  readonly to: string;
  readonly locale: InvitationLocale;
  readonly tenantName: string;
  readonly acceptUrl: string;
  readonly expiresAt: Date;
}

/**
 * Port: the notification service, which sends the email while this service waits and stores
 * nothing (docs/adr/0035). Asked with this service's own identity (docs/adr/0034). Throws
 * MembersUnavailableError when the email was not sent.
 */
export interface InvitationMailer {
  send(tenantId: string, email: InvitationEmail): Promise<void>;
}

/** The address has an open invitation already (409). */
export class InvitedAlreadyError extends Error {
  constructor() {
    super('This address has an open invitation already.');
    this.name = 'InvitedAlreadyError';
  }
}

/** The tenant made INVITATIONS_PER_DAY invitations in the last day (409). */
export class InvitationBudgetError extends Error {
  constructor() {
    super('This tenant made the most invitations a day allows. Try again tomorrow.');
    this.name = 'InvitationBudgetError';
  }
}

/** No open invitation of the tenant has this id (404). */
export class InvitationNotFoundError extends Error {
  constructor() {
    super('No such open invitation.');
    this.name = 'InvitationNotFoundError';
  }
}

/** The link is unknown, used, withdrawn or expired: all look alike (404). */
export class InvitationInvalidError extends Error {
  constructor() {
    super('This invitation is not valid: it was used, withdrawn or has expired.');
    this.name = 'InvitationInvalidError';
  }
}

/** The invitation went to another address than the caller's verified one, or they have none (403). */
export class InvitationForAnotherAddressError extends Error {
  constructor() {
    super('This invitation is for another email address than the one of your account.');
    this.name = 'InvitationForAnotherAddressError';
  }
}

export interface InvitationRequest {
  readonly email: string;
  readonly locale: InvitationLocale;
  readonly role?: InvitedRole | undefined;
}

/** The declared return type of invitationUseCases, not a port: there is one implementation. */
export interface InvitationUseCases {
  list(tenantId: string): Promise<PendingInvitation[]>;
  /**
   * `token` is the inviter's verified access token, for the plan's limit and the role offered, which
   * the inviter must be allowed to give; `inviter` their subject.
   * The email is sent before this resolves; an invitation whose email was not sent is withdrawn.
   */
  invite(
    token: string,
    tenantId: string,
    inviter: string,
    request: InvitationRequest,
    correlationId: string,
  ): Promise<PendingInvitation>;
  /**
   * Sends an open invitation again (docs/adr/0057): a new one to the same address with the same
   * role, under the rules of `invite`, takes its place. The old link stops working, also when the
   * email then cannot be sent: the address is invited anew.
   */
  resend(
    token: string,
    tenantId: string,
    id: string,
    inviter: string,
    locale: InvitationLocale,
    correlationId: string,
  ): Promise<PendingInvitation>;
  revoke(tenantId: string, id: string, by: string, correlationId: string): Promise<void>;
  /** The tenant the caller now belongs to. */
  accept(acceptor: Acceptor, token: string, correlationId: string): Promise<Tenant>;
}

export interface InvitationDependencies {
  readonly store: InvitationStore;
  readonly checks: Pick<MemberChecks, 'memberLimit' | 'mayGiveRole'>;
  readonly secrets: InvitationSecrets;
  readonly mailer: InvitationMailer;
  /** The web app's page that accepts the invitation of a token. */
  readonly acceptUrl: (token: string) => string;
  readonly clock: () => Date;
}

// The caller's permission (tenancy.members.manage, for the list too: it shows addresses of people
// who are no members) is checked before list, invite, resend and revoke run (authorizeOperations). Accepting needs none: the link is the
// right, for the user with its address.
export function invitationUseCases(dependencies: InvitationDependencies): InvitationUseCases {
  const { store, checks, secrets, mailer, acceptUrl, clock } = dependencies;

  /** Stores the invitation, in the place of an open one if `replaces` names it, and emails its link. */
  async function send(
    token: string,
    tenantId: string,
    inviter: string,
    request: InvitationRequest,
    correlationId: string,
    replaces?: string,
  ): Promise<PendingInvitation> {
    const { role } = request;
    // The seat is taken now: the limit is not asked again when the invitation is accepted.
    const [limit] = await Promise.all([
      checks.memberLimit(token, tenantId),
      role === undefined ? undefined : checks.mayGiveRole(token, tenantId, role),
    ]);
    const secret = secrets.create();
    const createdAt = clock();
    const invitation: NewInvitation = {
      email: normalizeEmail(request.email),
      tokenHash: secrets.hash(secret),
      invitedBy: inviter,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + INVITATION_LIFETIME_MS),
      ...(role === undefined ? {} : { role }),
    };
    const result = await store.create(tenantId, invitation, limit, correlationId, replaces);
    if (result.status === 'gone') throw new InvitationNotFoundError();
    if (result.status === 'limit') throw new MemberLimitError();
    if (result.status === 'budget') throw new InvitationBudgetError();
    if (result.status === 'invited') throw new InvitedAlreadyError();
    if (result.status === 'inactive') throw new TenantAccessDeniedError();
    try {
      await mailer.send(tenantId, {
        to: invitation.email,
        locale: request.locale,
        tenantName: emailTenantName(result.tenantName),
        acceptUrl: acceptUrl(formatInvitationToken({ tenantId, secret })),
        expiresAt: invitation.expiresAt,
      });
    } catch (error) {
      // Nobody could accept it: it holds no seat. If even the withdrawal fails, the invitation
      // holds its seat until it expires (docs/adr/0035); the email's failure is the one reported.
      await store
        .revoke(tenantId, result.id, inviter, 'not-sent', correlationId, clock())
        .catch(() => false);
      if (error instanceof MembersUnavailableError) throw error;
      throw new MembersUnavailableError('the invitation email', error);
    }
    return {
      id: result.id,
      email: invitation.email,
      invitedBy: inviter,
      createdAt,
      expiresAt: invitation.expiresAt,
      ...(role === undefined ? {} : { role }),
    };
  }

  return {
    list(tenantId) {
      return store.list(tenantId, clock());
    },

    invite: (token, tenantId, inviter, request, correlationId) =>
      send(token, tenantId, inviter, request, correlationId),

    async resend(token, tenantId, id, inviter, locale, correlationId) {
      const open = (await store.list(tenantId, clock())).find((each) => each.id === id);
      if (open === undefined) throw new InvitationNotFoundError();
      const { email, role } = open;
      return send(token, tenantId, inviter, { email, role, locale }, correlationId, id);
    },

    async revoke(tenantId, id, by, correlationId) {
      if (!(await store.revoke(tenantId, id, by, 'withdrawn', correlationId, clock()))) {
        throw new InvitationNotFoundError();
      }
    },

    async accept(acceptor, token, correlationId) {
      const parsed = parseInvitationToken(token);
      if (parsed === undefined) throw new InvitationInvalidError();
      if (acceptor.email === undefined) throw new InvitationForAnotherAddressError();
      const result = await store.accept(
        parsed.tenantId,
        secrets.hash(parsed.secret),
        { subject: acceptor.subject, email: normalizeEmail(acceptor.email) },
        correlationId,
        clock(),
      );
      if (result.status === 'invalid') throw new InvitationInvalidError();
      if (result.status === 'other-address') throw new InvitationForAnotherAddressError();
      return result.tenant;
    },
  };
}
