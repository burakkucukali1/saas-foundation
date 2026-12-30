// Infrastructure: the system emails' ports on PostgreSQL (docs/adr/0048). Their table belongs to no
// tenant's view: every query runs in a transaction that sets SYSTEM_EMAILS_SETTING and no tenant,
// which row-level security requires. SQL uses parameters only.
import { withSettingsTransaction } from '@workspace/db';
import type pg from 'pg';
import { z } from 'zod';
import type { PasswordResetLog } from '../application/password-reset-emails.ts';
import type { SecurityNoticeLog } from '../application/security-notices.ts';
import type {
  DirectEmailLog,
  DueSystemEmail,
  SystemEmailQueue,
  SystemEmailRequest,
} from '../application/system-emails.ts';
import { LOCALES, type DeliveryOutcome } from '../domain/notification.ts';
import type { SystemEmail } from '../domain/system-email.ts';

/** The setting the table's policy needs (migrations, system_emails). */
export const SYSTEM_EMAILS_SETTING = 'app.system_emails';

/** The error text of a stored email this code cannot read (a bug): given up at once. */
export const UNREADABLE = 'unreadable';

const noParams = z.strictObject({});
const emailRow = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('welcome'),
    params: z.strictObject({ tenantName: z.string().min(1) }),
  }),
  z.object({ kind: z.literal('two-factor-enabled'), params: noParams }),
  z.object({ kind: z.literal('two-factor-disabled'), params: noParams }),
  z.object({ kind: z.literal('recovery-codes-regenerated'), params: noParams }),
]);

const dueRow = z.object({
  id: z.string(),
  address: z.string(),
  locale: z.enum(LOCALES),
  attempts: z.number().int().nonnegative(),
});

const attemptsRow = z.object({ attempts: z.number().int().nonnegative() });
const idRow = z.object({ id: z.string() });

function readDue(row: unknown): DueSystemEmail | undefined {
  const due = dueRow.safeParse(row);
  const email = emailRow.safeParse(row);
  if (!due.success || !email.success) return undefined;
  const { id, address, locale, attempts } = due.data;
  return { id, to: address, locale, attempts, email: email.data satisfies SystemEmail };
}

function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  return withSettingsTransaction(pool, { [SYSTEM_EMAILS_SETTING]: 'on' }, work);
}

/** Stores an outcome. A sent email keeps neither its address nor its facts. */
async function store(client: pg.PoolClient, id: string, outcome: DeliveryOutcome): Promise<void> {
  const result = await client.query(
    `UPDATE system_emails
        SET status = $2, attempts = $3, sent_at = $4, next_attempt_at = COALESCE($5, next_attempt_at),
            last_error = $6, failure = $7,
            address = CASE WHEN $2 = 'sent' THEN NULL ELSE address END,
            params = CASE WHEN $2 = 'sent' THEN '{}'::jsonb ELSE params END
      WHERE id = $1`,
    [
      id,
      outcome.status === 'pending' ? 'queued' : outcome.status,
      outcome.attempts,
      outcome.status === 'sent' ? outcome.at : null,
      outcome.status === 'pending' ? outcome.nextAttemptAt : null,
      outcome.status === 'sent' ? null : outcome.error,
      outcome.status === 'failed' ? outcome.failure : null,
    ],
  );
  if (result.rowCount !== 1) throw new Error('no such email');
}

const QUEUE_EMAIL = `INSERT INTO system_emails (id, tenant_id, kind, locale, address, params, next_attempt_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`;

function queued(id: string, request: SystemEmailRequest, at: Date): unknown[] {
  return [
    id,
    request.tenantId ?? null,
    request.email.kind,
    request.locale,
    request.to,
    JSON.stringify(request.email.params),
    at,
  ];
}

/** The security notices, each under the id of the change it is about: a second one is never made. */
export function postgresSecurityNoticeLog(pool: pg.Pool): SecurityNoticeLog {
  return {
    unknown(ids) {
      return inTransaction(pool, async (client) => {
        const result = await client.query(
          `SELECT id FROM unnest($1::uuid[]) AS asked (id)
            WHERE NOT EXISTS (SELECT FROM system_emails WHERE system_emails.id = asked.id)`,
          [ids],
        );
        return result.rows.map((row) => idRow.parse(row).id);
      });
    },
    add(id, request, at) {
      return inTransaction(pool, async (client) => {
        // Two instances of the service may see the same change.
        await client.query(`${QUEUE_EMAIL} ON CONFLICT (id) DO NOTHING`, queued(id, request, at));
      });
    },
  };
}

export function postgresSystemEmailQueue(pool: pg.Pool): SystemEmailQueue {
  return {
    add(id, request, at) {
      return inTransaction(pool, async (client) => {
        await client.query(QUEUE_EMAIL, queued(id, request, at));
      });
    },
    due(limit, now) {
      return inTransaction(pool, async (client) => {
        const result = await client.query(
          `SELECT id FROM system_emails
            WHERE status = 'queued' AND address IS NOT NULL AND next_attempt_at <= $1
            ORDER BY next_attempt_at, id
            LIMIT $2`,
          [now, limit],
        );
        return result.rows.map((row) => idRow.parse(row).id);
      });
    },
    attempt(id, now, work) {
      return inTransaction(pool, async (client) => {
        // Locked for the time of the send: another dispatcher skips it rather than sending it too.
        const result = await client.query(
          `SELECT id, kind, params, address, locale, attempts FROM system_emails
            WHERE id = $1 AND status = 'queued' AND address IS NOT NULL AND next_attempt_at <= $2
              FOR UPDATE SKIP LOCKED`,
          [id, now],
        );
        const row: unknown = result.rows[0];
        if (row === undefined) return 'skipped' as const;
        const due = readDue(row);
        // A row this code cannot read is given up at once, so it never comes back every round.
        const outcome: DeliveryOutcome =
          due === undefined
            ? {
                status: 'failed',
                attempts: attemptsRow.safeParse(row).data?.attempts ?? 0,
                error: UNREADABLE,
                failure: 'permanent',
              }
            : await work(due);
        await store(client, id, outcome);
        return outcome;
      });
    },
  };
}

export function postgresDirectEmailLog(pool: pg.Pool): DirectEmailLog {
  return {
    start(entry) {
      return inTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO system_emails (id, tenant_id, kind, locale, next_attempt_at)
           VALUES ($1, $2, $3, $4, now())`,
          [entry.id, entry.tenantId, entry.kind, entry.locale],
        );
      });
    },
    finish(id, outcome) {
      return inTransaction(pool, (client) => store(client, id, outcome));
    },
  };
}

const createdRow = z.object({ created_at: z.date() });

export function postgresPasswordResetLog(pool: pg.Pool): PasswordResetLog {
  return {
    admit({ id, subject, locale, at, since }, decide) {
      return inTransaction(pool, async (client) => {
        // One user's requests wait for each other here, so two at once cannot both be the last allowed.
        // Not for long: a holder that hangs must not keep the pool's connections.
        await client.query("SET LOCAL lock_timeout = '5s'");
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `password-reset:${subject}`,
        ]);
        const result = await client.query(
          `SELECT created_at FROM system_emails
            WHERE subject = $1 AND kind = 'password-reset' AND status <> 'failed' AND created_at > $2
            ORDER BY created_at DESC`,
          [subject, since],
        );
        const admission = decide(result.rows.map((row) => createdRow.parse(row).created_at));
        if (admission === 'admitted') {
          await client.query(
            `INSERT INTO system_emails (id, subject, kind, locale, next_attempt_at, created_at)
             VALUES ($1, $2, 'password-reset', $3, $4, $4)`,
            [id, subject, locale, at],
          );
        }
        return admission;
      });
    },
    finish(id, outcome) {
      return inTransaction(pool, (client) => store(client, id, outcome));
    },
  };
}
