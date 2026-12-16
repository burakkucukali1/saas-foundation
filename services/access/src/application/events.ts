// Events this service publishes (docs/adr/0012, docs/adr/0013): they tell every other service to
// forget cached decisions. The types and payloads are the contract in @workspace/contracts
// (access-v1.ts); a test keeps these in step with it.
import { z } from 'zod';

export const ASSIGNMENTS_CHANGED = 'access.assignments.changed.v1';
export const ROLE_CHANGED = 'access.role.changed.v1';

/** The same rule as subjectSchema in @workspace/contracts; a test keeps them equal. */
export const assignmentsChangedPayload = z.strictObject({
  subject: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[\x21-\x7e]+$/),
});
export const roleChangedPayload = z.strictObject({ roleId: z.uuid() });

export const MEMBERSHIP_APPLIED = 'access.membership.applied.v1';

export const membershipAppliedPayload = z.strictObject({
  subject: assignmentsChangedPayload.shape.subject,
  requestId: z.uuid(),
});

/** The answer to a tenancy.member.added.v1 event (docs/adr/0015). */
export function membershipApplied(
  subject: string,
  requestId: string,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = membershipAppliedPayload.parse({ subject, requestId });
  return { type: MEMBERSHIP_APPLIED, payload, correlationId, occurredAt };
}

/** An event to publish together with the change it reports (through the outbox). */
export interface OutgoingEvent {
  readonly type: string;
  readonly payload: unknown;
  /** The request (or event) that caused it; consumers log it. */
  readonly correlationId: string;
  readonly occurredAt: Date;
}

export function assignmentsChanged(
  subject: string,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = assignmentsChangedPayload.parse({ subject });
  return { type: ASSIGNMENTS_CHANGED, payload, correlationId, occurredAt };
}

export function roleChanged(
  roleId: string,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = roleChangedPayload.parse({ roleId });
  return { type: ROLE_CHANGED, payload, correlationId, occurredAt };
}
