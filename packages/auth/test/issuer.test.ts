import { describe, expect, it } from 'vitest';
import { adminBaseUrl, issuerUrl } from '../src/index.ts';

describe('adminBaseUrl', () => {
  it('finds the Admin REST API beside the issuer, also under a path', () => {
    expect(adminBaseUrl('http://localhost:8080/realms/example')).toBe(
      'http://localhost:8080/admin/realms/example',
    );
    expect(adminBaseUrl('https://id.example.test/auth/realms/example/')).toBe(
      'https://id.example.test/auth/admin/realms/example',
    );
    expect(() => adminBaseUrl('https://id.example.test/')).toThrow('Keycloak realm');
  });
});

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
