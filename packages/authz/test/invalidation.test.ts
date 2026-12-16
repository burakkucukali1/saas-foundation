import { describe, expect, it } from 'vitest';
import { applyAccessEvent, type AccessClient } from '../src/index.ts';

const TENANT = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b01';

function recordingClient(): { client: AccessClient; forgotten: string[] } {
  const forgotten: string[] = [];
  return {
    forgotten,
    client: {
      isAllowed: () => Promise.resolve(false),
      forgetSubject: (tenantId, subject) => forgotten.push(`subject ${tenantId} ${subject}`),
      forgetTenant: (tenantId) => forgotten.push(`tenant ${tenantId}`),
      forgetAll: () => forgotten.push('all'),
      size: 0,
    },
  };
}

/** userId null: a message without a validated publisher. */
function message(type: string, payload: unknown, userId: string | null = 'access') {
  return {
    content: Buffer.from(
      JSON.stringify({
        id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c04',
        type,
        tenantId: TENANT,
        correlationId: 'req-1',
        occurredAt: '2026-12-16T10:00:00.000Z',
        payload,
      }),
    ),
    properties: (userId === null ? {} : { userId }) as never,
  };
}

describe('applyAccessEvent', () => {
  it("forgets the subject's decisions when its assignments changed", () => {
    const { client, forgotten } = recordingClient();
    expect(
      applyAccessEvent(client, message('access.assignments.changed.v1', { subject: 'user-a' })),
    ).toBe('forgot-subject');
    expect(forgotten).toEqual([`subject ${TENANT} user-a`]);
  });

  it("forgets the tenant's decisions when one of its roles changed", () => {
    const { client, forgotten } = recordingClient();
    expect(
      applyAccessEvent(
        client,
        message('access.role.changed.v1', { roleId: '5e4d3c2b-1a09-4f8e-9d7c-6b5a4f3e2d05' }),
      ),
    ).toBe('forgot-tenant');
    expect(forgotten).toEqual([`tenant ${TENANT}`]);
  });

  it.each([
    [
      'another publisher',
      message('access.assignments.changed.v1', { subject: 'user-a' }, 'tenancy'),
    ],
    [
      'no validated publisher',
      message('access.assignments.changed.v1', { subject: 'user-a' }, null),
    ],
    ['another event type', message('access.policy.changed.v1', { subject: 'user-a' })],
    ['an invalid payload', message('access.assignments.changed.v1', { subject: '' })],
    [
      'an invalid envelope',
      { content: Buffer.from('not json'), properties: { userId: 'access' } as never },
    ],
  ])('ignores %s', (_case, event) => {
    const { client, forgotten } = recordingClient();
    expect(applyAccessEvent(client, event)).toBe('ignored');
    expect(forgotten).toEqual([]);
  });
});
