// A tenant's memberships for the member API (docs/adr/0024). Every query runs in the tenant's
// transaction (row-level security, docs/adr/0010), and each change writes its membership event to
// the outbox in the same transaction (docs/adr/0012). SQL with parameters only.
import { withTenantTransaction } from '@workspace/db';
import type pg from 'pg';
import type { AddResult, Member, MemberStore } from '../application/members.ts';
import {
  enqueueMemberAdded,
  enqueueMemberRemoved,
  nextMembershipVersion,
} from './membership-events.ts';

interface MemberRow {
  readonly subject: string;
  readonly created_at: Date;
}

export function postgresMemberStore(pool: pg.Pool): MemberStore {
  return {
    async list(tenantId) {
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query<MemberRow>(
          `SELECT subject, created_at FROM memberships
            WHERE tenant_id = $1 ORDER BY created_at, subject`,
          [tenantId],
        ),
      );
      return rows.map((row): Member => ({ subject: row.subject, since: row.created_at }));
    },

    async add(tenantId, member, limit, correlationId): Promise<AddResult> {
      return withTenantTransaction(pool, tenantId, async (client) => {
        // The tenant row's lock orders additions of one tenant: the count below cannot change
        // before this transaction commits. A tenant still being provisioned takes no members.
        const tenant = await client.query<{ status: string }>(
          'SELECT status FROM tenants WHERE id = $1 FOR UPDATE',
          [tenantId],
        );
        if (tenant.rows[0]?.status !== 'active') return 'inactive';
        if (limit !== null) {
          const { rows } = await client.query<{ members: number }>(
            'SELECT count(*)::int AS members FROM memberships WHERE tenant_id = $1',
            [tenantId],
          );
          if ((rows[0]?.members ?? 0) >= limit) return 'limit';
        }
        const inserted = await client.query(
          `INSERT INTO memberships (tenant_id, subject, created_at) VALUES ($1, $2, $3)
           ON CONFLICT (tenant_id, subject) DO NOTHING`,
          [tenantId, member.subject, member.since],
        );
        if (inserted.rowCount !== 1) return 'exists';
        // No system role: the caller gives one through the access service, under its rules.
        await enqueueMemberAdded(client, {
          tenantId,
          subject: member.subject,
          correlationId,
          at: member.since,
        });
        return 'added';
      });
    },

    async has(tenantId, subject) {
      const { rowCount } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query('SELECT 1 FROM memberships WHERE tenant_id = $1 AND subject = $2', [
          tenantId,
          subject,
        ]),
      );
      return rowCount === 1;
    },

    async nextVersion(tenantId) {
      return withTenantTransaction(pool, tenantId, (client) => nextMembershipVersion(client));
    },

    async remove(tenantId, subject, version, correlationId, at) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const { rowCount } = await client.query(
          'DELETE FROM memberships WHERE tenant_id = $1 AND subject = $2',
          [tenantId, subject],
        );
        if (rowCount !== 1) return false;
        await enqueueMemberRemoved(client, { tenantId, subject, correlationId, at }, version);
        return true;
      });
    },
  };
}
