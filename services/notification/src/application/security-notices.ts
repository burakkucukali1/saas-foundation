// Application layer: an email to the user whenever how they sign in changed (docs/adr/0053). The
// identity provider keeps those changes and records each one; this reads the records and queues the
// emails. So a notice goes out whoever made the change and wherever: closing the browser, or never
// coming back to the app, does not prevent it. An administrator's changes are not in these records.
import type { Locale } from '../domain/notification.ts';
import { noticeOf, type AccountChange, type SecurityNotice } from '../domain/security-notice.ts';
import type { SystemEmailRequest } from './system-emails.ts';

/** Port: the identity provider's records. Two implementations: Keycloak and in memory. */
export interface AccountChanges {
  /** The changes at or after `from`, oldest first; when there are more, they go on at `next`. */
  since(from: Date): Promise<{
    readonly changes: readonly AccountChange[];
    readonly next?: Date;
  }>;
}

export interface AccountContact {
  /** An address the user proved to have. */
  readonly address: string;
  readonly locale: Locale;
}

/** Port: where a user gets email, or undefined for one who is gone or has no verified address. */
export interface AccountContacts {
  contactOf(subject: string): Promise<AccountContact | undefined>;
}

/** Port: the notices queued so far, by the id of the change. PostgreSQL and in memory. */
export interface SecurityNoticeLog {
  /** Those of the ids that have no notice yet. */
  unknown(ids: readonly string[]): Promise<readonly string[]>;
  /** Queues the notice under the change's id; one that is there stays as it is. Rows must be kept
   * longer than NOTICE_LOOKBACK_MS, or a restart would send a notice again. */
  add(id: string, request: SystemEmailRequest, at: Date): Promise<void>;
}

/**
 * After a start: as long as the identity provider keeps its records (the realm's setting), less the
 * context below, so that a decision never lacks a record that has just expired.
 */
export const NOTICE_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
/** Every round reads this much again: records can appear late, and clocks differ. */
export const NOTICE_OVERLAP_MS = 60 * 60 * 1000;
/** How far before a change others matter to it: longer than codes can follow an app's setup. */
export const NOTICE_CONTEXT_MS = 60 * 60 * 1000;

export interface NoticeReport {
  readonly queued: number;
  /** Changes whose notice could not be queued; tried again in the next round. */
  readonly errors: number;
}

/** The declared return type of securityNotices, not a port: there is one implementation. */
export interface SecurityNotices {
  /** Queues a notice for every change that has none. */
  round(): Promise<NoticeReport>;
}

export function securityNotices(dependencies: {
  readonly changes: AccountChanges;
  readonly contacts: AccountContacts;
  readonly log: SecurityNoticeLog;
  readonly clock: () => Date;
}): SecurityNotices {
  const { changes: source, contacts, log, clock } = dependencies;
  let from: Date | undefined;
  /** Changes before this are read for what follows them, not told about. */
  let decideFrom: Date | undefined;
  /** The changes read lately: known ones are not decided again, and are context for new ones. */
  const seen = new Map<string, AccountChange>();
  /** Decided and not queued yet; one that fails stays here and holds up nobody else's. */
  const waiting = new Map<
    string,
    { readonly change: AccountChange; readonly kind: SecurityNotice }
  >();

  /** Reads on and decides; what it learns is kept even when queueing fails afterwards. */
  async function read(now: Date): Promise<void> {
    const lookback = now.getTime() - NOTICE_LOOKBACK_MS;
    from ??= new Date(lookback);
    decideFrom ??= new Date(lookback + NOTICE_CONTEXT_MS);
    const { changes, next } = await source.since(from);
    const fresh = changes.filter((change) => !seen.has(change.id));
    for (const change of fresh) seen.set(change.id, change);
    const all = [...seen.values()].sort((a, b) => a.at.getTime() - b.at.getTime());
    for (const change of fresh) {
      const kind = change.at < decideFrom ? undefined : noticeOf(change, all);
      if (kind !== undefined) waiting.set(change.id, { change, kind });
    }
    const overlap = new Date(now.getTime() - NOTICE_OVERLAP_MS);
    from = next ?? overlap;
    const needed = Math.min(from.getTime(), overlap.getTime()) - NOTICE_CONTEXT_MS;
    for (const [id, { at }] of seen) if (at.getTime() < needed) seen.delete(id);
    for (const [id, { change }] of waiting) if (change.at.getTime() < lookback) waiting.delete(id);
  }

  async function queue(change: AccountChange, kind: SecurityNotice): Promise<boolean> {
    const contact = await contacts.contactOf(change.subject);
    if (contact === undefined) return false;
    const { address: to, locale } = contact;
    await log.add(change.id, { to, locale, email: { kind, params: {} } }, clock());
    return true;
  }

  return {
    async round() {
      await read(clock());
      if (waiting.size === 0) return { queued: 0, errors: 0 };
      const unknown = new Set(await log.unknown([...waiting.keys()]));
      let queued = 0;
      let errors = 0;
      for (const [id, { change, kind }] of waiting) {
        try {
          if (unknown.has(id) && (await queue(change, kind))) queued += 1;
          waiting.delete(id);
        } catch {
          errors += 1;
        }
      }
      return { queued, errors };
    },
  };
}
