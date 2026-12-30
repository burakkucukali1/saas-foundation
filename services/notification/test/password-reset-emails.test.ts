import { describe, expect, it } from 'vitest';
import {
  NoAddressForResetError,
  passwordResetEmails,
  PasswordResetLimitError,
  PasswordResetNotSentError,
  PasswordResetUnavailableError,
  type PasswordResetSender,
} from '../src/application/password-reset-emails.ts';
import {
  admitReset,
  RESET_PAUSE_MS,
  RESET_WINDOW_MS,
  RESETS_PER_WINDOW,
} from '../src/domain/password-reset.ts';
import {
  adminBaseUrl,
  KeycloakAdminError,
  keycloakPasswordResetSender,
} from '../src/infrastructure/keycloak-password-reset.ts';
import { inMemorySystemEmails } from './support/in-memory-system-emails.ts';

const START = new Date('2026-12-30T10:00:00.000Z');
const after = (ms: number): Date => new Date(START.getTime() + ms);

describe('how often a user may ask for a password reset email', () => {
  it('admits the first one, and the next after a pause', () => {
    expect(admitReset([], START)).toBe('admitted');
    expect(admitReset([START], after(RESET_PAUSE_MS - 1))).toBe('too-soon');
    expect(admitReset([START], after(RESET_PAUSE_MS))).toBe('admitted');
  });

  it('admits a few a day, and more once the earliest is a day old', () => {
    const earlier = Array.from({ length: RESETS_PER_WINDOW }, (_, index) => after(index * 60_000));
    expect(admitReset(earlier.slice(1), after(60 * 60_000))).toBe('admitted');
    expect(admitReset(earlier, after(60 * 60_000))).toBe('daily-limit');
    expect(admitReset(earlier, after(RESET_WINDOW_MS))).toBe('admitted');
  });
});

function setup() {
  const memory = inMemorySystemEmails();
  const asked: string[] = [];
  const state: { now: Date; fail?: Error; logFailures: unknown[] } = {
    now: START,
    logFailures: [],
  };
  const sender: PasswordResetSender = {
    send(subject) {
      asked.push(subject);
      return state.fail === undefined ? Promise.resolve() : Promise.reject(state.fail);
    },
  };
  let ids = 0;
  const emails = passwordResetEmails({
    sender,
    log: memory.resets,
    clock: () => state.now,
    newId: () => `reset-${String((ids += 1))}`,
    onLogFailure: (error) => state.logFailures.push(error),
  });
  const request = (subject = 'user-a', hasVerifiedEmail = true): Promise<void> =>
    emails.request({ subject, hasVerifiedEmail, locale: 'de' });
  return { memory, asked, state, request };
}

describe('the password reset email', () => {
  it('is sent for the caller and recorded without an address', async () => {
    const { memory, asked, request } = setup();
    await request();
    expect(asked).toEqual(['user-a']);
    expect(memory.rows).toMatchObject([
      { kind: 'password-reset', subject: 'user-a', locale: 'de', status: 'sent', attempts: 1 },
    ]);
    expect(memory.rows[0]?.queued).toBeUndefined();
  });

  it('is refused too soon after the last one, for that user only', async () => {
    const { asked, state, request } = setup();
    await request();
    await expect(request()).rejects.toMatchObject({ limit: 'too-soon' });
    await request('user-b');
    state.now = after(RESET_PAUSE_MS);
    await request();
    expect(asked).toEqual(['user-a', 'user-b', 'user-a']);
  });

  it('is refused after the daily limit, and allowed again a day later', async () => {
    const { asked, state, request } = setup();
    for (let index = 0; index < RESETS_PER_WINDOW; index += 1) {
      state.now = after(index * RESET_PAUSE_MS);
      await request();
    }
    state.now = after(60 * RESET_PAUSE_MS);
    await expect(request()).rejects.toThrow(PasswordResetLimitError);
    await expect(request()).rejects.toMatchObject({ limit: 'daily-limit' });
    expect(asked).toHaveLength(RESETS_PER_WINDOW);
    state.now = after(RESET_WINDOW_MS);
    await request();
  });

  it('never goes out without a verified address', async () => {
    const { memory, asked, request } = setup();
    await expect(request('user-a', false)).rejects.toThrow(NoAddressForResetError);
    expect(asked).toEqual([]);
    expect(memory.rows).toEqual([]);
  });

  it('records a failure by its kind, and lets the user try again at once', async () => {
    const { memory, state, request } = setup();
    state.fail = new KeycloakAdminError(500);
    await expect(request()).rejects.toThrow(PasswordResetUnavailableError);
    expect(memory.rows).toMatchObject([
      { status: 'failed', failure: 'exhausted', lastError: 'KeycloakAdminError (500)' },
    ]);
    delete state.fail;
    await request();
    expect(memory.rows.at(-1)).toMatchObject({ status: 'sent' });
  });

  it('counts when nobody knows whether it went out: no answer in time', async () => {
    const { memory, state, request } = setup();
    state.fail = new DOMException('fictional timeout', 'TimeoutError');
    await expect(request()).rejects.toThrow(PasswordResetUnavailableError);
    expect(memory.rows).toMatchObject([{ status: 'queued' }]);
    delete state.fail;
    await expect(request()).rejects.toMatchObject({ limit: 'too-soon' });
  });

  it('counts as sent when only its record fails', async () => {
    const { memory, state, request } = setup();
    memory.resets.finish = () => Promise.reject(new Error('fictional outage'));
    await request();
    expect(state.logFailures).toHaveLength(1);
  });
});

describe("Keycloak's side of the password reset email", () => {
  it('finds the Admin REST API beside the issuer, also under a path', () => {
    expect(adminBaseUrl('http://localhost:8080/realms/example')).toBe(
      'http://localhost:8080/admin/realms/example',
    );
    expect(adminBaseUrl('https://id.example.test/auth/realms/example/')).toBe(
      'https://id.example.test/auth/admin/realms/example',
    );
    expect(() => adminBaseUrl('https://id.example.test/')).toThrow('Keycloak realm');
  });

  it('asks for one action, a new password, with the service’s own token and a short lifespan', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const answers = [204, 500];
    const sender = keycloakPasswordResetSender({
      issuer: 'https://id.example.test/realms/example',
      tokens: { token: () => Promise.resolve('fictional-service-token') },
      fetch: (url, init) => {
        calls.push({ url: url instanceof Request ? url.url : String(url), init });
        return Promise.resolve(new Response(null, { status: answers.shift() ?? 500 }));
      },
    });
    await sender.send('user/../a');
    expect(calls[0]?.url).toBe(
      'https://id.example.test/admin/realms/example/users/user%2F..%2Fa/execute-actions-email?lifespan=3600',
    );
    expect(calls[0]?.init).toMatchObject({
      method: 'PUT',
      body: '["UPDATE_PASSWORD"]',
      headers: { authorization: 'Bearer fictional-service-token' },
      redirect: 'error',
    });
    await expect(sender.send('user-a')).rejects.toThrow(KeycloakAdminError);
  });

  it('knows that nothing went out without a token or on a refusal, but not without an answer', async () => {
    const options = {
      issuer: 'https://id.example.test/realms/example',
      tokens: { token: () => Promise.resolve('fictional-service-token') },
      fetch: () => Promise.resolve(new Response(null, { status: 403 })),
    };
    const notSent = PasswordResetNotSentError;
    await expect(keycloakPasswordResetSender(options).send('user-a')).rejects.toThrow(notSent);
    const tokenless = { token: () => Promise.reject(new Error('fictional outage')) };
    await expect(
      keycloakPasswordResetSender({ ...options, tokens: tokenless }).send('user-a'),
    ).rejects.toThrow(notSent);
    const lost = keycloakPasswordResetSender({
      ...options,
      fetch: () => Promise.reject(new TypeError('fictional lost connection')),
    });
    await expect(lost.send('user-a')).rejects.not.toBeInstanceOf(notSent);
  });
});
