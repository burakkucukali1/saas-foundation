import type { PasswordResetLog } from '../../src/application/password-reset-emails.ts';
import type { SecurityNoticeLog } from '../../src/application/security-notices.ts';
import type {
  DirectEmailLog,
  SystemEmailQueue,
  SystemEmailRequest,
} from '../../src/application/system-emails.ts';
import type { DeliveryOutcome, Locale } from '../../src/domain/notification.ts';
import type { SystemEmail } from '../../src/domain/system-email.ts';

/** A row of the system emails as the in-memory state keeps it. */
export interface MemorySystemEmail {
  readonly id: string;
  readonly tenantId: string | undefined;
  readonly kind: string;
  /** Who asked for a password reset. */
  readonly subject?: string;
  readonly createdAt?: Date;
  readonly locale: Locale;
  /** The queued email; undefined for one that is only recorded, and once it was sent. */
  queued: { readonly to: string; readonly email: SystemEmail } | undefined;
  status: 'queued' | 'sent' | 'failed';
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | undefined;
  failure: 'permanent' | 'exhausted' | undefined;
}

/**
 * The system emails' ports in memory, one state for both, with the PostgreSQL adapters' behaviour
 * (test-integration checks those).
 */
export function inMemorySystemEmails(): {
  readonly queue: SystemEmailQueue;
  readonly log: DirectEmailLog;
  readonly resets: PasswordResetLog;
  /** Its parts can be replaced, to fail. */
  readonly notices: { -readonly [K in keyof SecurityNoticeLog]: SecurityNoticeLog[K] };
  readonly rows: MemorySystemEmail[];
} {
  const rows: MemorySystemEmail[] = [];

  const store = (row: MemorySystemEmail, outcome: DeliveryOutcome): void => {
    row.status = outcome.status === 'pending' ? 'queued' : outcome.status;
    row.attempts = outcome.attempts;
    row.lastError = outcome.status === 'sent' ? undefined : outcome.error;
    row.failure = outcome.status === 'failed' ? outcome.failure : undefined;
    if (outcome.status === 'pending') row.nextAttemptAt = outcome.nextAttemptAt;
    if (outcome.status === 'sent') row.queued = undefined;
  };
  const add = (
    row: Pick<
      MemorySystemEmail,
      'id' | 'tenantId' | 'kind' | 'locale' | 'queued' | 'subject' | 'createdAt'
    >,
    at: Date,
  ): void => {
    rows.push({
      ...row,
      status: 'queued',
      attempts: 0,
      nextAttemptAt: at,
      lastError: undefined,
      failure: undefined,
    });
  };
  const isDue = (row: MemorySystemEmail, now: Date): boolean =>
    row.status === 'queued' && row.queued !== undefined && row.nextAttemptAt <= now;

  const finish: DirectEmailLog['finish'] = (id, outcome) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (row === undefined) return Promise.reject(new Error('no such email'));
    store(row, outcome);
    return Promise.resolve();
  };

  const addRequest: SystemEmailQueue['add'] = (id, request: SystemEmailRequest, at) => {
    const { tenantId, locale, to, email } = request;
    add({ id, tenantId, kind: email.kind, locale, queued: { to, email } }, at);
    return Promise.resolve();
  };
  const known = (id: string): boolean => rows.some((row) => row.id === id);

  return {
    rows,
    notices: {
      unknown: (ids) => Promise.resolve(ids.filter((id) => !known(id))),
      add: (id, request, at) => (known(id) ? Promise.resolve() : addRequest(id, request, at)),
    },
    resets: {
      admit({ id, subject, locale, at, since }, decide) {
        const earlier = rows
          .filter((row) => row.kind === 'password-reset' && row.subject === subject)
          .filter((row) => row.status !== 'failed')
          .flatMap((row) =>
            row.createdAt !== undefined && row.createdAt > since ? [row.createdAt] : [],
          );
        const admission = decide(earlier);
        if (admission === 'admitted') {
          add(
            {
              id,
              tenantId: undefined,
              kind: 'password-reset',
              locale,
              queued: undefined,
              subject,
              createdAt: at,
            },
            at,
          );
        }
        return Promise.resolve(admission);
      },
      finish,
    },
    queue: {
      add: addRequest,
      due(limit, now) {
        return Promise.resolve(
          rows
            .filter((row) => isDue(row, now))
            .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
            .slice(0, limit)
            .map(({ id }) => id),
        );
      },
      async attempt(id, now, work) {
        const row = rows.find((candidate) => candidate.id === id);
        if (row?.queued === undefined || !isDue(row, now)) return 'skipped';
        const { locale, attempts, queued } = row;
        const outcome = await work({ id, locale, attempts, ...queued });
        store(row, outcome);
        return outcome;
      },
    },
    log: {
      start({ id, tenantId, kind, locale }) {
        add({ id, tenantId, kind, locale, queued: undefined }, new Date(0));
        return Promise.resolve();
      },
      finish,
    },
  };
}
