import { parseEnvelope, type HandlerContext } from '@workspace/messaging';
import { describe, expect, it } from 'vitest';
import type {
  MembershipChange,
  MembershipUseCases,
  MembershipWriter,
} from '../src/application/memberships.ts';
import { membershipHandlers } from '../src/presentation/messaging/membership-handlers.ts';

// The mapping from the tenancy service's events to the use cases. The consumer itself (inbox,
// publisher check, retries) is tested in packages/messaging; the whole path in the image test.

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';

interface Call {
  readonly use: 'added' | 'removed';
  readonly writer: MembershipWriter;
  readonly change: MembershipChange;
  readonly correlationId: string;
}

function recorder() {
  const calls: Call[] = [];
  const writers = new Map<string, MembershipWriter>();
  const writerFor = (_client: HandlerContext['client'], tenantId: string): MembershipWriter => {
    const writer: MembershipWriter = {
      lockTenant: () => Promise.reject(new Error('not used')),
      applyMembership: () => Promise.reject(new Error('not used')),
      addMembers: () => Promise.reject(new Error('not used')),
      publish: () => Promise.reject(new Error('not used')),
    };
    writers.set(tenantId, writer);
    return writer;
  };
  const record =
    (use: Call['use']) =>
    (writer: MembershipWriter, change: MembershipChange, correlationId: string): Promise<void> => {
      calls.push({ use, writer, change, correlationId });
      return Promise.resolve();
    };
  const useCases: MembershipUseCases = {
    memberAdded: record('added'),
    memberRemoved: record('removed'),
  };
  return { calls, writers, handlers: membershipHandlers(useCases, writerFor) };
}

function envelope(type: string, payload: unknown) {
  return parseEnvelope(
    Buffer.from(
      JSON.stringify({
        id: '0f000000-0000-4000-8000-000000000001',
        type,
        tenantId: TENANT,
        correlationId: 'evt-correlated',
        occurredAt: '2026-12-15T10:00:00.000Z',
        payload,
      }),
    ),
  );
}

// The handlers pass the client through to writerFor only; the recorder never touches it.
const context: HandlerContext = {
  client: Object.create(null) as HandlerContext['client'],
  logger: Object.create(null) as HandlerContext['logger'],
};

describe('the membership event handlers', () => {
  it.each([
    ['tenancy.member.added.v1', 'added', { subject: 'user-a', version: 3, systemRole: 'owner' }],
    ['tenancy.member.removed.v1', 'removed', { subject: 'user-a', version: 4 }],
  ] as const)(
    'hand %s to the %s use case with the tenant, subject, version and correlation id',
    async (type, use, payload) => {
      const { calls, writers, handlers } = recorder();
      const handler = handlers[type];
      if (handler === undefined) throw new Error(`no handler for ${type}`);
      await handler.process(envelope(type, payload), context);
      expect(calls).toEqual([
        {
          use,
          writer: writers.get(TENANT),
          change: { subject: 'user-a', version: payload.version },
          correlationId: 'evt-correlated',
        },
      ]);
    },
  );

  it('handle only the tenancy membership events', () => {
    expect(Object.keys(recorder().handlers).sort()).toEqual([
      'tenancy.member.added.v1',
      'tenancy.member.removed.v1',
    ]);
  });
});
