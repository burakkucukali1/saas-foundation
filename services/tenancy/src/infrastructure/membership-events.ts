// The membership events (docs/adr/0015), shared by provisioning (the owner) and the member API
// (docs/adr/0024). Each carries the next value of one sequence, so the consumers apply a subject's
// changes in the order they were made, whatever order they arrive in.
import {
  TENANCY_EVENTS,
  type MemberAddedPayload,
  type MemberRemovedPayload,
} from '@workspace/contracts';
import { enqueueEvent } from '@workspace/messaging';
import type pg from 'pg';

/** The next membership event version (migrations/1766500000000_create-provisioning.sql). */
export async function nextMembershipVersion(client: pg.PoolClient): Promise<number> {
  const { rows } = await client.query<{ version: string }>(
    `SELECT nextval('membership_event_versions')::text AS version`,
  );
  const version = Number(rows[0]?.version);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error('The membership event version is out of range.');
  }
  return version;
}

interface EventContext {
  readonly tenantId: string;
  readonly subject: string;
  readonly correlationId: string;
  readonly at: Date;
}

/**
 * Writes `tenancy.member.added.v1` to the outbox of the client's transaction; returns its id. The
 * event carries `version` when the membership row stores it (docs/adr/0031), else the next one.
 * `systemRole` is given as it is (provisioning's owner); `grant`, an invitation's role, only if
 * whoever offered it may give it (docs/adr/0052).
 */
export async function enqueueMemberAdded(
  client: pg.PoolClient,
  context: EventContext,
  options: Partial<Pick<MemberAddedPayload, 'systemRole' | 'grant' | 'version'>> = {},
): Promise<string> {
  const { systemRole, grant, version } = options;
  const payload: MemberAddedPayload = {
    subject: context.subject,
    version: version ?? (await nextMembershipVersion(client)),
    ...(systemRole === undefined ? {} : { systemRole }),
    ...(grant === undefined ? {} : { grant }),
  };
  const event = await enqueueEvent(client, {
    type: TENANCY_EVENTS.memberAdded,
    tenantId: context.tenantId,
    correlationId: context.correlationId,
    occurredAt: context.at,
    payload,
  });
  return event.id;
}

/**
 * Writes `tenancy.member.removed.v1` to the outbox of the client's transaction, with `version`
 * when its removal was reserved at one (docs/adr/0031), else with the next one; `removedBy` when a
 * member did it (docs/adr/0061).
 */
export async function enqueueMemberRemoved(
  client: pg.PoolClient,
  context: EventContext,
  options: Partial<Pick<MemberRemovedPayload, 'version' | 'removedBy'>> = {},
): Promise<void> {
  const { version, removedBy } = options;
  const payload: MemberRemovedPayload = {
    subject: context.subject,
    version: version ?? (await nextMembershipVersion(client)),
    ...(removedBy === undefined ? {} : { removedBy }),
  };
  await enqueueEvent(client, {
    type: TENANCY_EVENTS.memberRemoved,
    tenantId: context.tenantId,
    correlationId: context.correlationId,
    occurredAt: context.at,
    payload,
  });
}
