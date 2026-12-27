import { describe, expect, it } from 'vitest';
import { browserErrorReportingConfig } from '../src/app/_shell/error-reporting-config.ts';

// The layout renders the browser's reporter only with a configuration (docs/adr/0027).

const DSN = 'https://fictionalkey@o000000.ingest.example.test/4500000000000000';

describe("the browser's error reporting configuration", () => {
  it.each([{}, { SENTRY_DSN: '' }, { SENTRY_DSN: '  ' }])(
    'is absent without a DSN, so the page loads no SDK: %j',
    (env) => {
      expect(browserErrorReportingConfig(env)).toBeUndefined();
    },
  );

  it('carries the DSN, the environment and the release, and nothing else', () => {
    expect(
      browserErrorReportingConfig({
        SENTRY_DSN: DSN,
        SENTRY_ENVIRONMENT: 'staging',
        SENTRY_RELEASE: 'web@1.2.3',
        SESSION_SECRET: 'fictional-secret-value',
      }),
    ).toEqual({ dsn: DSN, environment: 'staging', release: 'web@1.2.3' });
  });
});
