import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from '../src/server/csp.ts';

function directive(policy: string, name: string): string[] {
  const found = policy.split('; ').find((entry) => entry.startsWith(`${name} `));
  return found?.split(' ').slice(1) ?? [];
}

const options = {
  nonce: 'fictional-nonce',
  identityProvider: new URL('http://localhost:15080/realms/example-product'),
  development: false,
};

describe('the Content-Security-Policy', () => {
  it('lets pages connect to the app only, without error reporting', () => {
    expect(directive(contentSecurityPolicy(options), 'connect-src')).toEqual(["'self'"]);
  });

  it("adds Sentry's origin to connect-src when error reporting is on (docs/adr/0027)", () => {
    const policy = contentSecurityPolicy({
      ...options,
      errorReporting: 'https://o000000.ingest.example.test',
    });
    expect(directive(policy, 'connect-src')).toEqual([
      "'self'",
      'https://o000000.ingest.example.test',
    ]);
    // Nothing else is opened for it.
    expect(directive(policy, 'script-src')).not.toContain('https://o000000.ingest.example.test');
    expect(directive(policy, 'default-src')).toEqual(["'self'"]);
  });
});
