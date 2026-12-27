import { describe, expect, it } from 'vitest';
import { accessUrl } from '../src/index.ts';

describe('accessUrl', () => {
  it.each([
    ['http://access:3000', 'http://access:3000'],
    ['https://access.example.test/', 'https://access.example.test'],
  ])('accepts %s', (value, parsed) => {
    expect(accessUrl.parse(value)).toBe(parsed);
  });

  it.each([
    'ftp://access.example.test',
    'http://access:3000/?debug=1',
    'http://access:3000/#x',
    'http://user:fictional@access:3000',
    'http://user@access:3000',
    'not a url',
  ])('refuses %s', (value) => {
    expect(accessUrl.safeParse(value).success).toBe(false);
  });
});
