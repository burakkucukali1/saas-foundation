import type {
  ConfirmationListener,
  SelfServiceOwners,
  SelfServiceUseCases,
  WelcomeEmail,
  WelcomeMailer,
} from '../../src/application/self-service.ts';
import { fakeConfirmations, type inMemoryProvisioningStore } from './in-memory-provisioning.ts';

type Store = ReturnType<typeof inMemoryProvisioningStore>;

/**
 * SelfServiceOwners over the in-memory provisioning store: its memberships and sagas, and members
 * of tenants that store does not know (`otherMembers`).
 */
export function inMemorySelfServiceOwners(store: Store): SelfServiceOwners & {
  readonly otherMembers: Set<string>;
  readonly locked: Set<string>;
} {
  const otherMembers = new Set<string>();
  const locked = new Set<string>();
  return {
    otherMembers,
    locked,
    lock(subject) {
      if (locked.has(subject)) return Promise.resolve(undefined);
      locked.add(subject);
      return Promise.resolve(() => {
        locked.delete(subject);
        return Promise.resolve();
      });
    },
    isMember(subject) {
      const member =
        otherMembers.has(subject) ||
        [...store.members].some((entry) => entry.endsWith(`/${subject}`));
      return Promise.resolve(member);
    },
    unfinishedSlug(subject) {
      const saga = [...store.sagas.values()].find(
        (item) =>
          item.request.owner === subject &&
          (item.state === 'running' || item.state === 'compensating'),
      );
      return Promise.resolve(saga?.request.slug);
    },
  };
}

/** A listener that confirms at once (or never), and counts how often it was opened and closed. */
export function fakeListeners(): {
  readonly listen: () => Promise<ConfirmationListener>;
  readonly counts: { opened: number; closed: number };
  /** When false, no confirmation comes: the saga times out and is undone. */
  answering: boolean;
  /** When true, the broker cannot be reached. */
  down: boolean;
  /** Makes each listener wait to be opened until the returned function is called. */
  hold(): () => void;
} {
  let held: Promise<void> | undefined;
  const counts = { opened: 0, closed: 0 };
  const listeners = {
    counts,
    answering: true,
    down: false,
    hold() {
      const { promise, resolve } = Promise.withResolvers<undefined>();
      held = promise;
      return () => {
        held = undefined;
        resolve(undefined);
      };
    },
    async listen(): Promise<ConfirmationListener> {
      await held;
      if (listeners.down) throw new Error('ECONNREFUSED');
      counts.opened += 1;
      const confirmations = fakeConfirmations();
      confirmations.answering = listeners.answering;
      return {
        waitFor: (requestId) => confirmations.waitFor(requestId),
        close: () => {
          counts.closed += 1;
          return Promise.resolve();
        },
      };
    },
  };
  return listeners;
}

/** A welcome mailer that records what it was asked, or fails when `failing`. */
export function recordingWelcomeMailer(): WelcomeMailer & {
  readonly sent: { tenantId: string; email: WelcomeEmail }[];
  failing: boolean;
} {
  const sent: { tenantId: string; email: WelcomeEmail }[] = [];
  return {
    sent,
    failing: false,
    send(tenantId, email) {
      if (this.failing) return Promise.reject(new Error('the mail server is gone'));
      sent.push({ tenantId, email });
      return Promise.resolve();
    },
  };
}

/** For HTTP tests of other operations: self-service is tested in test/self-service.test.ts. */
export const unusedSelfService: SelfServiceUseCases = {
  create: () => Promise.reject(new Error('self-service is not part of this test')),
};
