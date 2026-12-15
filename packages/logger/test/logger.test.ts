import { describe, expect, it } from 'vitest';
import { createLogger, type DestinationStream, type Logger } from '../src/index.ts';
import { MAX_STRING_LENGTH, REDACTED, redactString } from '../src/redact.ts';

// Fictional values only.
const EMAIL = 'alice@example.test';
const PASSWORD = 'correct-horse-battery-staple';
// Fictional JWT (payload {"sub":"alice"}, signature the text "signature"); allowed in the secret scan.
const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhbGljZSJ9.c2lnbmF0dXJl'; // gitleaks:allow

function capture(): { logger: Logger; lines: () => Record<string, unknown>[]; raw: () => string } {
  const written: string[] = [];
  const destination: DestinationStream = { write: (line: string) => written.push(line) };
  return {
    logger: createLogger({ name: 'test-service', level: 'debug', destination }),
    lines: () => written.map((line) => JSON.parse(line) as Record<string, unknown>),
    raw: () => written.join(''),
  };
}

describe('createLogger', () => {
  it('writes JSON lines with the service name, a level label and an ISO time', () => {
    const { logger, lines } = capture();
    logger.info({ orderCount: 3 }, 'started');
    expect(lines()[0]).toMatchObject({
      service: 'test-service',
      level: 'info',
      msg: 'started',
      orderCount: 3,
    });
    expect(String(lines()[0]?.['time'])).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('redacts a password at the top level and deep inside nested objects and arrays', () => {
    const { logger, raw, lines } = capture();
    logger.info({ password: PASSWORD, user: { profile: [{ credentials: { pass: PASSWORD } }] } });
    expect(raw()).not.toContain(PASSWORD);
    expect(lines()[0]?.['password']).toBe(REDACTED);
  });

  it('redacts the authorization header and cookies of a logged request', () => {
    const { logger, raw } = capture();
    logger.info({
      req: {
        method: 'GET',
        headers: { authorization: `Bearer ${JWT}`, cookie: 'session=abc123', accept: 'json' },
      },
    });
    expect(raw()).not.toContain(JWT);
    expect(raw()).not.toContain('abc123');
    expect(raw()).toContain('"accept":"json"');
  });

  it('redacts email addresses in fields, messages, child bindings and error messages', () => {
    const { logger, raw } = capture();
    logger.info({ email: EMAIL, note: `invited ${EMAIL}` }, `sent mail to ${EMAIL}`);
    logger.child({ contact: EMAIL }).warn('child line');
    logger
      .child({ requestId: 'r-1' })
      .child({ owner: { email: EMAIL } })
      .warn('grandchild line');
    logger.error(new Error(`duplicate key (email)=(${EMAIL})`));
    expect(raw()).not.toContain(EMAIL);
    expect(raw()).toContain('sent mail to [REDACTED]');
    expect(raw()).toContain('"requestId":"r-1","owner":{"email":"[REDACTED]"}');
  });

  it('redacts bearer tokens, JWTs and passwords in connection strings inside messages', () => {
    const { logger, raw } = capture();
    logger.warn(`retrying with Bearer ${JWT}`);
    logger.warn(`raw token ${JWT}`);
    logger.warn(
      `cannot connect to postgres://tenancy_app:${PASSWORD}@db.example.test:5432/tenancy`,
    );
    expect(raw()).not.toContain(JWT);
    expect(raw()).not.toContain(PASSWORD);
    expect(raw()).toContain('postgres://tenancy_app:[REDACTED]@db.example.test:5432/tenancy');
  });

  it('logs errors with type, message, stack and code only, dropping detail properties', () => {
    const { logger, lines } = capture();
    const error = Object.assign(new Error('insert failed'), {
      code: '23505',
      detail: `Key (email)=(${EMAIL}) already exists.`,
    });
    logger.error({ err: error }, 'query failed');
    const err = lines()[0]?.['err'] as Record<string, unknown>;
    expect(Object.keys(err).sort()).toEqual(['code', 'message', 'stack', 'type']);
    expect(err).toMatchObject({ type: 'Error', message: 'insert failed', code: '23505' });
  });

  it('uses the error message as the log message when an error is logged alone', () => {
    const { logger, lines } = capture();
    logger.error(new Error('broker unavailable'));
    expect(lines()[0]).toMatchObject({ msg: 'broker unavailable', err: { type: 'Error' } });
  });

  it('survives circular references and leaves the caller object unchanged', () => {
    const { logger, lines } = capture();
    const input: Record<string, unknown> = { password: PASSWORD };
    input['self'] = input;
    logger.info(input);
    expect(lines()[0]?.['self']).toBe('[CIRCULAR]');
    expect(input['password']).toBe(PASSWORD);
  });

  it('redacts interpolated parameters, also after an error and inside objects', () => {
    const { logger, raw } = capture();
    logger.error(new Error('invite failed'), 'invite failed for %s', EMAIL);
    logger.info('login by %s with %o', EMAIL, { password: PASSWORD });
    logger.info({ attempt: 2 }, 'retry for %s', EMAIL);
    expect(raw()).not.toContain(EMAIL);
    expect(raw()).not.toContain(PASSWORD);
    expect(raw()).toContain('invite failed for [REDACTED]');
  });

  it('redacts secrets split between the message template and its parameters', () => {
    const { logger, raw } = capture();
    logger.info('Authorization: Bearer %s', JWT.replace(/\./g, ''));
    logger.info('connecting to postgres://%s:%s@db.example.test/app', 'tenancy_app', PASSWORD);
    expect(raw()).not.toContain(JWT.replace(/\./g, ''));
    expect(raw()).not.toContain(PASSWORD);
  });

  it.each([
    'pass',
    'passwd',
    'Password',
    'pwd',
    'dbPass',
    'userPassword',
    'x-api-key',
    'Authorization',
    'set-cookie',
    'refreshToken',
    'connectionString',
    'dsn',
    'clientSecret',
    'passphrase',
    'apiKey',
    'privateKey',
    'sessionId',
    'cardNumber',
    'ipAddress',
    'phone',
    'jwt',
    'otp',
    'ssn',
    'iban',
    'ip',
  ])('redacts the value of the key %s', (key) => {
    const { logger, raw } = capture();
    logger.info({ [key]: PASSWORD });
    expect(raw()).not.toContain(PASSWORD);
  });

  it('keeps ordinary keys that merely contain sensitive-looking letters', () => {
    const { logger, lines } = capture();
    const ordinary = {
      bypassCache: true,
      compass: 'north',
      authorName: 'Ada',
      zip: '12345',
      shipping: 'standard',
      description: 'fictional',
      tipAmount: 2,
    };
    logger.info(ordinary);
    expect(lines()[0]).toMatchObject(ordinary);
  });

  it.each([
    `DB_PASSWORD=${PASSWORD}`,
    `PGPASSWORD=${PASSWORD} psql`,
    `password: ${PASSWORD}`,
    `{"token":"${PASSWORD}"}`,
    `{"refresh_token": "${PASSWORD}"}`,
    `x-api-key=${PASSWORD}`,
    `postgres://tenancy_app:p@ss-${PASSWORD}@db.example.test/app`,
  ])('redacts the secret in the message %s', (message) => {
    const { logger, raw } = capture();
    logger.warn(message);
    expect(raw()).not.toContain(PASSWORD);
    expect(raw()).toContain('[REDACTED]');
  });

  it('redacts a quoted secret with spaces up to the closing quote', () => {
    const { logger, lines } = capture();
    logger.warn("password='fictional pass phrase' user=tenancy_app");
    expect(lines()[0]?.['msg']).toBe('password=[REDACTED] user=tenancy_app');
  });

  it('redacts Basic credentials inside a message', () => {
    const { logger, lines } = capture();
    logger.warn('Authorization: Basic ZmljdGlvbmFsOnNlY3JldA==');
    expect(lines()[0]?.['msg']).toBe('Authorization: Basic [REDACTED]');
  });

  it('keeps ordinary key=value text readable', () => {
    const { logger, lines } = capture();
    logger.info('status_code=500 tokens: 5 zipcode=12345');
    expect(lines()[0]?.['msg']).toBe('status_code=500 tokens: 5 zipcode=12345');
  });

  it('redacts email addresses used as object keys and inside error causes', () => {
    const { logger, raw } = capture();
    logger.info({ counts: { [EMAIL]: 3 } });
    logger.error(new Error('outer', { cause: new Error(`no mailbox ${EMAIL}`) }));
    expect(raw()).not.toContain(EMAIL);
  });

  it.each([
    `GET /callback?code=${PASSWORD}&state=1`,
    `GET /reset?token=${PASSWORD}`,
    `host=db.example.test password=${PASSWORD} user=tenancy_app`,
    `postgres://:${PASSWORD}@db.example.test/app`,
  ])('redacts the secret in %s', (message) => {
    const { logger, raw } = capture();
    logger.warn(message);
    expect(raw()).not.toContain(PASSWORD);
  });

  it('respects the configured level', () => {
    const written: string[] = [];
    const logger = createLogger({
      name: 'quiet',
      level: 'warn',
      destination: { write: (line: string) => written.push(line) },
    });
    logger.info('hidden');
    logger.warn('shown');
    expect(written).toHaveLength(1);
  });
});

describe('redactString on long input', () => {
  it.each([
    ['letters', 'a'.repeat(100_000)],
    ['repeated scheme prefixes', 'a://:'.repeat(20_000)],
    ['repeated email prefixes', 'a.'.repeat(50_000)],
    ['repeated key prefixes', 'x-'.repeat(50_000)],
  ])('stays fast and bounded for 100 kB of %s', (_case, input) => {
    const started = performance.now();
    const result = redactString(input);
    expect(performance.now() - started).toBeLessThan(250);
    expect(result.length).toBeLessThanOrEqual(MAX_STRING_LENGTH + 20);
    expect(result.endsWith('…[truncated]')).toBe(true);
  });

  it('still redacts a secret inside the kept part', () => {
    expect(redactString(`password=${PASSWORD} ${'a'.repeat(MAX_STRING_LENGTH)}`)).toMatch(
      /^password=\[REDACTED\] a+…\[truncated\]$/,
    );
  });
});
