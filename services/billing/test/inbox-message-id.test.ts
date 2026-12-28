import { describe, expect, it } from 'vitest';
import { inboxMessageId } from '../src/infrastructure/postgres-billing-store.ts';

const UUID_V5 = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('the inbox id of a webhook delivery', () => {
  it('is a version 5 UUID, the same for every delivery of one event', () => {
    const id = inboxMessageId('stripe', 'evt_placeholder');
    expect(id).toMatch(UUID_V5);
    expect(inboxMessageId('stripe', 'evt_placeholder')).toBe(id);
  });

  it('differs between events, and between providers for the same event id', () => {
    const ids = new Set([
      inboxMessageId('stripe', 'evt_a'),
      inboxMessageId('stripe', 'evt_b'),
      inboxMessageId('fake', 'evt_a'),
    ]);
    expect(ids.size).toBe(3);
  });
});
