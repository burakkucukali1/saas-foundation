// Adapter of the MembershipWriter port: the writes of one event, in the consumer's tenant
// transaction (the inbox row is part of it), so an event is applied exactly once.
import { enqueueEvent } from '@workspace/messaging';
import type pg from 'pg';
import type { MembershipWriter } from '../application/memberships.ts';
import { lockTenantRow } from './postgres-entitlement-store.ts';

export function postgresMembershipWriter(
  client: pg.PoolClient,
  tenantId: string,
): MembershipWriter {
  return {
    lockTenant: () => lockTenantRow(client, tenantId),

    async applyMembership(subject, version, member) {
      // Read under the tenant lock that lockTenant took, so nothing changes it in between.
      const previous = await client.query<{ member: boolean }>(
        'SELECT member FROM memberships WHERE tenant_id = $1 AND subject = $2',
        [tenantId, subject],
      );
      // The WHERE keeps the highest version: an older event updates nothing.
      const { rowCount } = await client.query(
        `INSERT INTO memberships (tenant_id, subject, version, member) VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, subject) DO UPDATE
           SET version = EXCLUDED.version, member = EXCLUDED.member
         WHERE memberships.version < EXCLUDED.version`,
        [tenantId, subject, version, member],
      );
      return { applied: rowCount === 1, wasMember: previous.rows[0]?.member ?? false };
    },

    async addMembers(delta) {
      const { rows } = await client.query<{ members: number }>(
        `UPDATE tenant_entitlements SET members = members + $2 WHERE tenant_id = $1
          RETURNING members`,
        [tenantId, delta],
      );
      const row = rows[0];
      if (row === undefined) throw new Error('The tenant row is missing; lockTenant comes first.');
      return row.members;
    },

    async publish(event) {
      await enqueueEvent(client, { ...event, tenantId });
    },
  };
}
