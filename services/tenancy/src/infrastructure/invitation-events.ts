// The invitation events (docs/adr/0035), written to the outbox of the caller's transaction
// (docs/adr/0012). They name the invitation and the users involved, never its address.
import type { TENANCY_EVENTS } from '@workspace/contracts';
import {
  type InvitationAcceptedPayload,
  type InvitationCreatedPayload,
  type InvitationRevokedPayload,
} from '@workspace/contracts';
import { enqueueEvent } from '@workspace/messaging';
import type pg from 'pg';

interface EventContext {
  readonly tenantId: string;
  readonly correlationId: string;
  readonly at: Date;
}

type Invitation =
  | {
      readonly type: typeof TENANCY_EVENTS.invitationCreated;
      readonly payload: InvitationCreatedPayload;
    }
  | {
      readonly type: typeof TENANCY_EVENTS.invitationAccepted;
      readonly payload: InvitationAcceptedPayload;
    }
  | {
      readonly type: typeof TENANCY_EVENTS.invitationRevoked;
      readonly payload: InvitationRevokedPayload;
    };

export async function enqueueInvitationEvent(
  client: pg.PoolClient,
  context: EventContext,
  event: Invitation,
): Promise<void> {
  await enqueueEvent(client, {
    type: event.type,
    tenantId: context.tenantId,
    correlationId: context.correlationId,
    occurredAt: context.at,
    payload: event.payload,
  });
}
