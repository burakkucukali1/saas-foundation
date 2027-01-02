// Application layer: self-service tenants (docs/adr/0039). A signed-in user with a verified address
// who belongs to no tenant makes one for themselves. It runs the provisioning saga (docs/adr/0015)
// with the user as owner and a pool placement, then has the notification service send a welcome
// email. The abuse control is the rule itself: one tenant for a user who has none, under a lock of
// that user, so two requests at once cannot make two. The plan is the entitlement service's choice,
// from the tenant's origin in the provisioned event.
import { emailTenantName, type InvitationLocale } from '../domain/invitation.ts';
import type { OwnerConfirmations, ProvisioningUseCases, Release } from './provisioning.ts';
import { ProvisioningConflictError, ProvisioningInProgressError } from './provisioning.ts';

/** Port: what self-service must know of a user, across tenants. */
export interface SelfServiceOwners {
  /** Takes the user's self-service lock until released; undefined when another request holds it. */
  lock(subject: string): Promise<Release | undefined>;
  /** Whether the user is a member of any tenant, whatever its status. */
  isMember(subject: string): Promise<boolean>;
  /**
   * The slug of a tenant whose saga makes the user its owner and has not ended (running or
   * compensating); undefined when there is none.
   */
  unfinishedSlug(subject: string): Promise<string | undefined>;
}

/** Port: listens for the access service's answers for the length of one request. */
export interface ConfirmationListener extends OwnerConfirmations {
  close(): Promise<void>;
}

export interface WelcomeEmail {
  readonly to: string;
  readonly locale: InvitationLocale;
  readonly tenantName: string;
}

/**
 * Port: the notification service takes the welcome email and sends it soon after (docs/adr/0034,
 * 0039, 0048). Throws when it did not take it; the tenant stays.
 */
export interface WelcomeMailer {
  send(tenantId: string, email: WelcomeEmail): Promise<void>;
}

/** The signed-in user: their subject, and their address when Keycloak verified it. */
export interface SignedInUser {
  readonly subject: string;
  readonly email?: string;
}

export interface SelfServiceRequest {
  readonly slug: string;
  readonly name: string;
  /** The language of the welcome email. */
  readonly locale: InvitationLocale;
}

export interface CreatedTenant {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  /** Whether the welcome email was accepted for sending; the tenant was made in any case. */
  readonly welcomed: boolean;
}

/** The user's address is not verified (403): self-service needs one. */
export class EmailNotVerifiedError extends Error {
  constructor() {
    super('A tenant can be made only with a verified email address.');
    this.name = 'EmailNotVerifiedError';
  }
}

/** The user is a member of a tenant already (409): self-service is for a user without one. */
export class HasTenantError extends Error {
  constructor() {
    super('You are a member of a tenant already.');
    this.name = 'HasTenantError';
  }
}

/** The broker could not be reached, so the owner could not be confirmed (503). */
export class SelfServiceUnavailableError extends Error {
  constructor(cause: unknown) {
    super('A tenant cannot be made now. Try again later.', { cause });
    this.name = 'SelfServiceUnavailableError';
  }
}

export interface SelfServiceDependencies {
  readonly owners: SelfServiceOwners;
  /** Opens a listener before anything is published, so no answer is missed. */
  readonly listen: () => Promise<ConfirmationListener>;
  /** The saga, with the listener of this request. */
  readonly provisioning: (confirmations: OwnerConfirmations) => ProvisioningUseCases;
  readonly welcome: WelcomeMailer;
  /** How many requests may run at once; one more is answered 503 at once. 2 by default. */
  readonly maxConcurrent?: number;
}

/** The declared return type of selfServiceUseCases, not a port: there is one implementation. */
export interface SelfServiceUseCases {
  /**
   * Makes the user's tenant and makes them its owner. Throws EmailNotVerifiedError, HasTenantError,
   * ProvisioningInProgressError (another request of the user, or an unfinished tenant of theirs
   * with another slug), ProvisioningConflictError (the slug is taken), ProvisioningRuleError,
   * SelfServiceUnavailableError, or ProvisioningFailedError when the saga failed, undone or not.
   */
  create(user: SignedInUser, request: SelfServiceRequest): Promise<CreatedTenant>;
}

export function selfServiceUseCases(dependencies: SelfServiceDependencies): SelfServiceUseCases {
  const { owners, listen, provisioning, welcome } = dependencies;
  const maxConcurrent = dependencies.maxConcurrent ?? 2;

  async function provisionFor(subject: string, request: SelfServiceRequest) {
    let listener: ConfirmationListener;
    try {
      listener = await listen();
    } catch (error) {
      throw new SelfServiceUnavailableError(error);
    }
    try {
      return await provisioning(listener).provision({
        slug: request.slug,
        name: request.name,
        owner: subject,
        placement: 'pool',
        origin: 'self-service',
      });
    } finally {
      await listener.close().catch(() => undefined);
    }
  }

  /**
   * The user's tenant, made under their lock: a tenant of theirs that stopped half-way (its owner
   * may be a member already) is finished with its own slug only; otherwise they must be a member of
   * nothing.
   */
  async function provisionOnce(subject: string, request: SelfServiceRequest) {
    const release = await owners.lock(subject);
    if (release === undefined) throw new ProvisioningInProgressError();
    try {
      const unfinished = await owners.unfinishedSlug(subject);
      if (unfinished !== undefined && unfinished !== request.slug) {
        throw new ProvisioningInProgressError();
      }
      if (unfinished === undefined && (await owners.isMember(subject))) throw new HasTenantError();
      const result = await provisionFor(subject, request);
      // An active tenant of this slug whose owner is no member any more: not theirs to take.
      if (result.outcome === 'existing') {
        throw new ProvisioningConflictError('The slug is taken by another tenant.');
      }
      return result;
    } finally {
      await release();
    }
  }

  // Each request holds its locks and waits for the saga: a few at a time, the rest answered 503 at
  // once, so sign-ups never take every database connection of the service.
  let running = 0;

  return {
    async create(user, request) {
      const { email } = user;
      if (email === undefined) throw new EmailNotVerifiedError();
      if (running >= maxConcurrent) {
        throw new SelfServiceUnavailableError(new Error('Too many tenants are being made.'));
      }
      running += 1;
      let result;
      try {
        result = await provisionOnce(user.subject, request);
      } finally {
        running -= 1;
      }
      // After the lock: the tenant is active, and the email changes nothing about it.
      const name = request.name.trim();
      const welcomed = await welcome
        .send(result.tenantId, {
          to: email,
          locale: request.locale,
          tenantName: emailTenantName(name),
        })
        .then(
          () => true,
          () => false,
        );
      return { id: result.tenantId, slug: result.slug, name, welcomed };
    },
  };
}
