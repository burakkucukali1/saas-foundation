import type { ErrorEvent } from '@sentry/core';
import { describe, expect, it } from 'vitest';
import { scrubEvent } from '../src/scrub.ts';

// An event as an SDK could build it, with everything that must never leave the process. All values
// are fictional.
const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJmaWN0aW9uYWwifQ.c2lnbmF0dXJl'; // gitleaks:allow (fictional)

function fullEvent(): ErrorEvent {
  return {
    type: undefined,
    event_id: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
    timestamp: 1_800_000_000,
    level: 'error',
    platform: 'node',
    environment: 'local',
    release: 'saas@1.0.0',
    server_name: 'workstation-of-a-person',
    sdk: { name: 'sentry.javascript.node', version: '11.29.0' },
    message: `request failed with Authorization: Bearer ${TOKEN}`,
    request: {
      url: 'http://localhost/t/north?token=fictional-query-token',
      method: 'POST',
      headers: { cookie: '__Host-session=fictional-session-id', authorization: `Bearer ${TOKEN}` },
      cookies: { session: 'fictional-session-id' },
      data: '{"password":"fictional-password"}',
    },
    user: { id: 'fictional-user', email: 'alice@example.test', ip_address: '192.0.2.1' },
    extra: { body: { password: 'fictional-password' } },
    contexts: {
      runtime: { name: 'node' },
      trace: { trace_id: '0'.repeat(32), span_id: '1'.repeat(16) },
    },
    breadcrumbs: [{ message: 'GET /account', data: { cookie: 'fictional-session-id' } }],
    fingerprint: ['custom'],
    modules: { pino: '10.4.0' },
    tags: {
      service: 'tenancy',
      tenant_id: '0b9c1c5e-7d1a-4c3e-9f3a-2f4b5c6d7e8f',
      request_id: 'req-123',
      user_email: 'alice@example.test',
      route: '/t/:tenantId',
    },
    exception: {
      values: [
        {
          type: 'Error',
          value: 'could not connect to postgres://app:fictional-db-password@db/tenancy',
          mechanism: { type: 'generic', handled: true, data: { secret: 'x' } },
          stacktrace: {
            frames: [
              {
                filename: '/app/src/main.ts',
                function: 'handler',
                lineno: 10,
                colno: 5,
                in_app: true,
                context_line: 'const password = "fictional-password";',
                pre_context: ['// before'],
                post_context: ['// after'],
                vars: { password: 'fictional-password' },
              },
            ],
          },
        },
      ],
    },
  };
}

describe('the event allowlist', () => {
  it('keeps only the allowed fields: no request, user, extra, contexts, breadcrumbs or host', () => {
    const scrubbed = scrubEvent(fullEvent());
    expect(Object.keys(scrubbed).sort()).toEqual(
      [
        'environment',
        'event_id',
        'exception',
        'level',
        'message',
        'platform',
        'release',
        'sdk',
        'tags',
        'timestamp',
      ].sort(),
    );
    const text = JSON.stringify(scrubbed);
    for (const leaked of [
      'fictional-session-id',
      'fictional-password',
      'fictional-query-token',
      'fictional-db-password',
      'alice@example.test',
      '192.0.2.1',
      'workstation-of-a-person',
      TOKEN,
    ]) {
      expect(text).not.toContain(leaked);
    }
  });

  it('keeps only the tenant id, the request id and the service as tags', () => {
    expect(scrubEvent(fullEvent()).tags).toEqual({
      service: 'tenancy',
      tenant_id: '0b9c1c5e-7d1a-4c3e-9f3a-2f4b5c6d7e8f',
      request_id: 'req-123',
    });
    const odd = { ...fullEvent(), tags: { tenant_id: 'has spaces and; more', request_id: 7 } };
    expect(scrubEvent(odd).tags).toEqual({});
  });

  it("redacts messages and exception values with the logger's rules", () => {
    const scrubbed = scrubEvent(fullEvent());
    expect(scrubbed.message).toBe('request failed with Authorization: Bearer [REDACTED]');
    expect(scrubbed.exception?.values?.[0]?.value).toBe(
      'could not connect to postgres://app:[REDACTED]@db/tenancy',
    );
  });

  it('blanks values that PostgreSQL quotes in its error messages', () => {
    const event = fullEvent();
    const [exception] = event.exception?.values ?? [];
    if (exception !== undefined) {
      exception.value = 'invalid input syntax for type uuid: "fictional-not-a-uuid"';
    }
    expect(scrubEvent(event).exception?.values?.[0]?.value).toBe(
      'invalid input syntax for type uuid: "[REDACTED]"',
    );
  });

  it('blanks the values PostgreSQL puts after a key in its error messages', () => {
    const event = fullEvent();
    const [exception] = event.exception?.values ?? [];
    if (exception !== undefined) {
      exception.value =
        'duplicate key value violates unique constraint "members_name_key": Key (name)=(Alice (Example) Ltd) already exists.';
    }
    const value = scrubEvent(event).exception?.values?.[0]?.value;
    expect(value).toBe(
      'duplicate key value violates unique constraint "[REDACTED]": Key (name)=([REDACTED]) already exists.',
    );
  });

  it("keeps only the origin and path of a page address in a frame's file", () => {
    const event = fullEvent();
    const frames = event.exception?.values?.[0]?.stacktrace?.frames ?? [];
    frames.push(
      {
        filename:
          'http://localhost:15000/t/north?state=fictional-state&token=fictional-query-token#top',
        lineno: 1,
      },
      {
        filename: 'https://user:fictional-url-password@app.example.test/t/north#fictional-fragment',
        lineno: 2,
      },
    );
    const scrubbed = scrubEvent(event).exception?.values?.[0]?.stacktrace?.frames ?? [];
    expect(scrubbed.map((frame) => frame.filename)).toEqual([
      '/app/src/main.ts',
      'http://localhost:15000/t/north',
      'https://app.example.test/t/north',
    ]);
  });

  it('keeps the stack frames, without source lines or local variables', () => {
    const [exception] = scrubEvent(fullEvent()).exception?.values ?? [];
    expect(exception?.type).toBe('Error');
    expect(exception?.mechanism).toEqual({ type: 'generic', handled: true });
    expect(exception?.stacktrace?.frames).toEqual([
      { filename: '/app/src/main.ts', function: 'handler', lineno: 10, colno: 5, in_app: true },
    ]);
  });

  it('does not change the event it is given', () => {
    const event = fullEvent();
    scrubEvent(event);
    expect(event).toEqual(fullEvent());
  });
});
