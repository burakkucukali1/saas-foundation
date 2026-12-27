import { describe, expect, it } from 'vitest';
import { ingestOrigin, isDsn, readErrorReportingConfig } from '../src/config.ts';

// Fictional DSNs: example hosts, made-up keys and project ids.
const DSN = 'https://fictionalpublickey0123@o000000.ingest.example.test/4500000000000000';

describe('the error reporting configuration', () => {
  it('is off without SENTRY_DSN, or with an empty one', () => {
    expect(readErrorReportingConfig({})).toBeUndefined();
    expect(readErrorReportingConfig({ SENTRY_DSN: '', SENTRY_ENVIRONMENT: 'ci' })).toBeUndefined();
    expect(readErrorReportingConfig({ SENTRY_DSN: '   ' })).toBeUndefined();
  });

  it('takes the DSN, environment and release from the environment', () => {
    expect(
      readErrorReportingConfig({
        SENTRY_DSN: DSN,
        SENTRY_ENVIRONMENT: 'staging',
        SENTRY_RELEASE: 'saas@1.2.3',
      }),
    ).toEqual({ dsn: DSN, environment: 'staging', release: 'saas@1.2.3' });
  });

  it('defaults the environment to local and leaves the release out', () => {
    expect(readErrorReportingConfig({ SENTRY_DSN: DSN, SENTRY_RELEASE: '' })).toEqual({
      dsn: DSN,
      environment: 'local',
    });
  });

  it('refuses a malformed value, naming the variable but never the value', () => {
    const malformed = 'https://fictional-secret-value@ingest.example.test/not-a-project';
    expect(() => readErrorReportingConfig({ SENTRY_DSN: malformed })).toThrow('SENTRY_DSN');
    try {
      readErrorReportingConfig({ SENTRY_DSN: malformed });
    } catch (error) {
      expect(String(error)).not.toContain('fictional-secret-value');
    }
    expect(() =>
      readErrorReportingConfig({ SENTRY_DSN: DSN, SENTRY_ENVIRONMENT: 'has spaces' }),
    ).toThrow('SENTRY_ENVIRONMENT');
    expect(() => readErrorReportingConfig({ SENTRY_DSN: DSN, SENTRY_RELEASE: 'a;b' })).toThrow(
      'SENTRY_RELEASE',
    );
  });

  it('accepts only DSNs with a key and a project id, over https or to this machine', () => {
    expect(isDsn(DSN)).toBe(true);
    expect(isDsn('https://key@sentry.example.test/some/path/42')).toBe(true);
    expect(isDsn('http://key@127.0.0.1:9999/1')).toBe(true);
    expect(isDsn('http://key@ingest.example.test/1')).toBe(false);
    expect(isDsn('https://ingest.example.test/1')).toBe(false);
    expect(isDsn('https://key:secret@ingest.example.test/1')).toBe(false);
    expect(isDsn('https://key@ingest.example.test/1?x=1')).toBe(false);
    expect(isDsn('https://key@ingest.example.test/')).toBe(false);
    expect(isDsn('not a url')).toBe(false);
  });

  it("gives the DSN's origin for the browser's connect-src", () => {
    expect(ingestOrigin({ dsn: DSN, environment: 'local' })).toBe(
      'https://o000000.ingest.example.test',
    );
  });
});
