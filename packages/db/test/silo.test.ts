import { describe, expect, it } from 'vitest';
import { isServiceDatabase, siloDatabaseName, withDatabase } from '../src/silo.ts';

describe('siloDatabaseName', () => {
  it('names the database after the service and the tenant id without hyphens', () => {
    expect(siloDatabaseName('sample', '0A0A0A0A-0000-4000-8000-00000000000A')).toBe(
      'sample_0a0a0a0a00004000800000000000000a',
    );
  });

  it('stays within 63 characters for the longest service name', () => {
    const service = 'a'.repeat(30);
    expect(siloDatabaseName(service, '0a0a0a0a-0000-4000-8000-00000000000a')).toHaveLength(63);
  });

  it.each([
    ['Sample', '0a0a0a0a-0000-4000-8000-00000000000a'],
    ['sample', 'not-a-uuid'],
    ['sample"; DROP DATABASE x; --', '0a0a0a0a-0000-4000-8000-00000000000a'],
  ])('refuses service %s with tenant %s', (service, tenant) => {
    expect(() => siloDatabaseName(service, tenant)).toThrow();
  });
});

describe('isServiceDatabase', () => {
  it.each([
    ['sample', true],
    ['sample_0a0a0a0a00004000800000000000000a', true],
    ['sample_0A0A0A0A00004000800000000000000A', false],
    ['sample_0a0a', false],
    ['samplex', false],
    ['other_0a0a0a0a00004000800000000000000a', false],
  ])('%s belongs to sample: %s', (database, expected) => {
    expect(isServiceDatabase('sample', database)).toBe(expected);
  });
});

describe('withDatabase', () => {
  it('replaces only the database of a connection string', () => {
    expect(
      withDatabase('postgres://app:p%40ss@db.test:5432/sample?sslmode=require', 'sample_x'),
    ).toBe('postgres://app:p%40ss@db.test:5432/sample_x?sslmode=require');
  });
});
