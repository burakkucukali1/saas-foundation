import { describe, expect, it } from 'vitest';
import { issuerUrl } from '../src/index.ts';

describe('issuerUrl', () => {
  it.each([
    ['https://login.example.test/realms/fictional', 'https://login.example.test/realms/fictional'],
    ['https://login.example.test/realms/fictional/', 'https://login.example.test/realms/fictional'],
    ['http://localhost:15080/realms/fictional', 'http://localhost:15080/realms/fictional'],
    ['http://127.0.0.1:15080/realms/fictional', 'http://127.0.0.1:15080/realms/fictional'],
  ])('accepts %s', (value, parsed) => {
    expect(issuerUrl.parse(value)).toBe(parsed);
  });

  it.each([
    'http://login.example.test/realms/fictional',
    'https://login.example.test/realms/fictional?x=1',
    'https://login.example.test/realms/fictional#top',
    'https://user:secret@login.example.test/realms/fictional',
    'https://user@login.example.test/realms/fictional',
    'not a url',
  ])('refuses %s', (value) => {
    expect(issuerUrl.safeParse(value).success).toBe(false);
  });
});
