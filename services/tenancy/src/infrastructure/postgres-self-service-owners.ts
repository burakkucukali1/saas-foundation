// What self-service must know of a user across tenants (docs/adr/0039), read through the app role.
// Memberships and sagas are read as the user's own (app.subject, migrations/
// 1767300000000_create-self-service.sql); the slug of a saga's tenant under app.provisioning as
// well, since a saga before its owner step has no membership yet.
import { withSettingsTransaction } from '@workspace/db';
import type pg from 'pg';
import type { SelfServiceOwners } from '../application/self-service.ts';
import { PROVISIONING_SETTING, sessionLock } from './postgres-provisioning-store.ts';
import { SUBJECT_SETTING, withSubjectTransaction } from './postgres-tenant-directory.ts';

/** Self-service locks use this prefix, so they cannot collide with the slug locks of provisioning. */
const LOCK_PREFIX = 'tenancy.self-service:';

/** `locks` holds the users' session locks, as in postgresProvisioningStore. */
export function postgresSelfServiceOwners(pool: pg.Pool, locks: pg.Pool = pool): SelfServiceOwners {
  return {
    // Held for the whole request, across the saga.
    lock: (subject) => sessionLock(locks, `${LOCK_PREFIX}${subject}`),

    async isMember(subject) {
      const { rows } = await withSubjectTransaction(pool, subject, (client) =>
        client.query<{ member: boolean }>(
          'SELECT EXISTS (SELECT 1 FROM memberships WHERE subject = $1) AS member',
          [subject],
        ),
      );
      return rows[0]?.member === true;
    },

    async unfinishedSlug(subject) {
      const { rows } = await withSettingsTransaction(
        pool,
        { [SUBJECT_SETTING]: subject, [PROVISIONING_SETTING]: 'on' },
        (client) =>
          client.query<{ slug: string }>(
            `SELECT t.slug FROM provisioning_sagas s JOIN tenants t ON t.id = s.tenant_id
              WHERE s.owner_subject = $1 AND s.state IN ('running', 'compensating')
              ORDER BY s.started_at LIMIT 1`,
            [subject],
          ),
      );
      return rows[0]?.slug;
    },
  };
}
