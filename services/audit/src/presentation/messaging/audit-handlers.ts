// Presentation for events: the events the audit service records, each with the contract version it
// is parsed with (@workspace/contracts). The consumer (main.ts) runs each handler in the event's
// tenant transaction, after checking that the service the type names published it (docs/adr/0012).
// A payload that does not match its contract goes to the dead-letter queue, where it stays for
// inspection: the audit records hold only facts in their published form.
import {
  ACCESS_EVENTS,
  ACCESS_EVENTS_V2,
  assignmentsChangedPayload,
  assignmentsChangedV2Payload,
  BILLING_EVENTS,
  ENTITLEMENT_EVENTS,
  entitlementOperatorActionPayload,
  invitationAcceptedPayload,
  invitationCreatedPayload,
  invitationRevokedPayload,
  limitReachedPayload,
  memberAddedPayload,
  memberRemovedPayload,
  membershipAppliedPayload,
  planChangedPayload,
  roleChangedPayload,
  roleChangedV2Payload,
  subscriptionChangedPayload,
  TENANCY_EVENTS,
  tenancyOperatorActionPayload,
  tenantProvisionedPayload,
  type Actor,
} from '@workspace/contracts';
import {
  eventHandler,
  PermanentEventError,
  type EventHandler,
  type HandlerContext,
} from '@workspace/messaging';
import type { z } from 'zod';
import type { AuditAppender, AuditUseCases } from '../../application/audit.ts';

/** The consumer's name: queues `audit.events…`. */
export const AUDIT_CONSUMER = 'events';

type Appenders = (client: HandlerContext['client'], tenantId: string) => AuditAppender;

/** Builds the handler of one event type from the use cases and the appender of a transaction. */
type HandlerFactory = (audit: AuditUseCases, appenderFor: Appenders) => EventHandler;

/** An audited event: its contract's payload schema, and the subject it is about, if it names one. */
function audited<S extends z.ZodType>(
  schema: S,
  subjectOf?: (payload: z.output<S>) => string | undefined,
): HandlerFactory {
  return (audit, appenderFor) =>
    eventHandler(schema, async (event, { client, logger }) => {
      // Every contract payload is a JSON object (z.strictObject); a schema that is not one is a bug.
      const payload: unknown = event.payload;
      if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
        throw new PermanentEventError(`The payload of ${event.type} is not an object.`);
      }
      const outcome = await audit.record(appenderFor(client, event.tenantId), {
        // PostgreSQL returns uuids in lowercase; the record's id is the stored one from the start.
        id: event.id.toLowerCase(),
        type: event.type,
        subject: subjectOf?.(event.payload),
        correlationId: event.correlationId,
        occurredAt: new Date(event.occurredAt),
        payload: Object.fromEntries(Object.entries(payload)),
      });
      if (outcome === 'duplicate') logger.info('event already recorded');
      // Only a service that reuses another's event id causes this: kept in the dead-letter queue,
      // with its alert, instead of missing without a word (docs/adr/0065).
      if (outcome === 'id-taken') {
        throw new PermanentEventError(`The id of ${event.type} is taken by another event.`);
      }
    });
}

/** The user or operator who made a change; undefined when the system did, or nobody is named. */
function nameOf(actor: Actor | undefined): string | undefined {
  switch (actor?.kind) {
    case 'user':
      return actor.subject;
    case 'operator':
      return actor.operator;
    case 'system':
    case undefined:
      return undefined;
  }
}

/**
 * An event that a newer version, published next to it, says in full: checked by its contract and
 * acknowledged, never recorded, so each fact is recorded once. It stays handled because its broker
 * binding stays once declared (docs/adr/0036): unhandled, it would fill the dead-letter queue.
 */
function superseded(schema: z.ZodType, by: string): HandlerFactory {
  return () =>
    eventHandler(schema, ({ type }, { logger }) => {
      logger.debug({ type, recordedAs: by }, 'event recorded through its newer version');
      return Promise.resolve();
    });
}

/**
 * Every event of the foundation's services, by its newest version. A new event type is added here
 * (and to a test) to be audited; until then it reaches no queue of the audit service.
 */
export const AUDITED_EVENTS: Readonly<Record<string, HandlerFactory>> = {
  [TENANCY_EVENTS.memberAdded]: audited(memberAddedPayload, (payload) => payload.subject),
  [TENANCY_EVENTS.memberRemoved]: audited(memberRemovedPayload, (payload) => payload.subject),
  [TENANCY_EVENTS.tenantProvisioned]: audited(tenantProvisionedPayload),
  // The member who acted: the invitation events name no address (docs/adr/0035).
  [TENANCY_EVENTS.invitationCreated]: audited(
    invitationCreatedPayload,
    (payload) => payload.invitedBy,
  ),
  [TENANCY_EVENTS.invitationAccepted]: audited(
    invitationAcceptedPayload,
    (payload) => payload.subject,
  ),
  [TENANCY_EVENTS.invitationRevoked]: audited(
    invitationRevokedPayload,
    (payload) => payload.revokedBy,
  ),
  [ACCESS_EVENTS.assignmentsChanged]: audited(
    assignmentsChangedPayload,
    (payload) => payload.subject,
  ),
  // Next to version 1, which also tells of roles that came or went with a membership: version 2 says
  // which role someone gave or took away, and who (docs/adr/0061). The activity page shows version 2.
  [ACCESS_EVENTS_V2.assignmentsChanged]: audited(
    assignmentsChangedV2Payload,
    (payload) => payload.subject,
  ),
  // Version 2 says what the role was before and is after; its subject is no member (docs/adr/0036).
  [ACCESS_EVENTS.roleChanged]: superseded(roleChangedPayload, ACCESS_EVENTS_V2.roleChanged),
  [ACCESS_EVENTS_V2.roleChanged]: audited(roleChangedV2Payload),
  [ACCESS_EVENTS.membershipApplied]: audited(
    membershipAppliedPayload,
    (payload) => payload.subject,
  ),
  [ENTITLEMENT_EVENTS.planChanged]: audited(planChangedPayload, ({ actor }) => nameOf(actor)),
  [ENTITLEMENT_EVENTS.limitReached]: audited(limitReachedPayload),
  // The operator's client acted (docs/adr/0038).
  [TENANCY_EVENTS.operatorActed]: audited(
    tenancyOperatorActionPayload,
    (payload) => payload.operator,
  ),
  [ENTITLEMENT_EVENTS.operatorActed]: audited(
    entitlementOperatorActionPayload,
    (payload) => payload.operator,
  ),
  [BILLING_EVENTS.subscriptionChanged]: audited(subscriptionChangedPayload, ({ actor }) =>
    nameOf(actor),
  ),
};

export function auditHandlers(
  audit: AuditUseCases,
  appenderFor: Appenders,
): Readonly<Record<string, EventHandler>> {
  return Object.fromEntries(
    Object.entries(AUDITED_EVENTS).map(([type, factory]) => [type, factory(audit, appenderFor)]),
  );
}
