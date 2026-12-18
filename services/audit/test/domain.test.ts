import { describe, expect, it } from 'vitest';
import { isOlder, sourceOf } from '../src/domain/audit-record.ts';

const at = (iso: string, id: string) => ({ recordedAt: new Date(iso), id });
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

describe('the source of an event', () => {
  it.each([
    ['access.role.changed.v1', 'access'],
    ['tenancy.member.added.v1', 'tenancy'],
    ['entitlement.limit.reached.v1', 'entitlement'],
  ])('of %s is %s', (type, source) => {
    expect(sourceOf(type)).toBe(source);
  });
});

describe('the order of records, newest first', () => {
  it('puts an earlier recording after a later one', () => {
    expect(isOlder(at('2026-12-15T10:00:00.000Z', B), at('2026-12-15T10:00:00.001Z', A))).toBe(
      true,
    );
    expect(isOlder(at('2026-12-15T10:00:00.001Z', A), at('2026-12-15T10:00:00.000Z', B))).toBe(
      false,
    );
  });

  it('breaks a tie of recording times by id, as the database index does', () => {
    expect(isOlder(at('2026-12-15T10:00:00.000Z', A), at('2026-12-15T10:00:00.000Z', B))).toBe(
      true,
    );
    expect(isOlder(at('2026-12-15T10:00:00.000Z', B), at('2026-12-15T10:00:00.000Z', A))).toBe(
      false,
    );
  });

  it('does not count a record as older than itself', () => {
    expect(isOlder(at('2026-12-15T10:00:00.000Z', A), at('2026-12-15T10:00:00.000Z', A))).toBe(
      false,
    );
  });
});
