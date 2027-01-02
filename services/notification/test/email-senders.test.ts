import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EmailMessage } from '../src/application/email-sender.ts';
import { createEmailSender } from '../src/infrastructure/email-provider.ts';
import { RESEND_ENDPOINT, resendEmailSender } from '../src/infrastructure/resend-email-sender.ts';
import { smtpEmailSender } from '../src/infrastructure/smtp-email-sender.ts';
import { TEST_BRAND } from './support/rendered.ts';

// The provider adapters without a provider: Resend's API as a fake fetch, SMTP as a scripted server
// on this machine. The real Resend: `pnpm resend:check` (docs/adr/0048).

const message: EmailMessage = {
  to: 'alice@example.test',
  idempotencyKey: `system-email/${'x'.repeat(300)}`,
  content: {
    locale: 'en',
    subject: 'Hello',
    heading: 'Hello',
    paragraphs: ['A text.'],
    footer: 'Why.',
  },
};
const API_KEY = 'fictional-key';

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function resend(
  answer: (init: RequestInit | undefined) => Response | Promise<Response>,
  timeoutMs?: number,
) {
  const calls: Call[] = [];
  const sender = resendEmailSender({
    apiKey: API_KEY,
    from: 'mail@example.test',
    brand: { ...TEST_BRAND, productName: 'Example "Product"' },
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    fetch: (url, init) => {
      calls.push({ url: String(url instanceof Request ? url.url : url), init: init ?? {} });
      return Promise.resolve().then(() => answer(init));
    },
  });
  return { sender, calls };
}

const refusal =
  (status: number, name?: string, headers: Record<string, string> = {}) =>
  () =>
    new Response(
      name === undefined
        ? 'not json'
        : JSON.stringify({ statusCode: status, name, message: 'refused alice@example.test' }),
      { status, headers },
    );

describe('the Resend adapter', () => {
  it('posts the rendered email with the key, a short idempotency key and the product as sender', async () => {
    const { sender, calls } = resend(() => Response.json({ id: 'fictional' }));
    await sender.send(message);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(RESEND_ENDPOINT);
    const { method, headers, body, redirect } = calls[0]?.init ?? {};
    expect(method).toBe('POST');
    expect(redirect).toBe('error');
    expect(headers).toMatchObject({
      authorization: `Bearer ${API_KEY}`,
      'content-type': 'application/json',
      'idempotency-key': expect.stringMatching(/^[0-9a-f]{64}$/) as string,
    });
    expect(JSON.parse(typeof body === 'string' ? body : '')).toEqual({
      from: '"Example Product" <mail@example.test>',
      to: ['alice@example.test'],
      subject: 'Hello',
      html: expect.stringContaining('A text.') as string,
      text: expect.stringContaining('A text.') as string,
      // An email about an account or its security offers no way to stop it.
      headers: {},
    });
  });

  it("gives an email someone asked for the headers of the mail client's own unsubscribe", async () => {
    const { sender, calls } = resend(() => Response.json({ id: 'fictional' }));
    const unsubscribeUrl = 'https://app.example.test/api/unsubscribe?token=fictional';
    await sender.send({ ...message, unsubscribeUrl });
    const { body } = calls[0]?.init ?? {};
    expect(JSON.parse(typeof body === 'string' ? body : '')).toMatchObject({
      headers: {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });
  });

  it('sends the same idempotency key for every attempt of one email', async () => {
    const { sender, calls } = resend(() => Response.json({ id: 'fictional' }));
    await sender.send(message);
    await sender.send(message);
    await sender.send({ ...message, idempotencyKey: 'another' });
    const keys = calls.map((call) => new Headers(call.init.headers).get('idempotency-key'));
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it.each([
    [400, 'validation_error', false],
    [422, 'invalid_parameter', false],
    [409, 'invalid_idempotent_request', false],
    [409, 'concurrent_idempotent_requests', true],
    [409, 'resource_locked', true],
    // The configuration is wrong, not the email: it is sent once the key or domain is fixed.
    [401, 'restricted_api_key', true],
    [403, 'validation_error', true],
    [429, 'rate_limit_exceeded', true],
    [500, 'application_error', true],
    [503, 'service_unavailable', true],
  ])('reads %d %s as retryable: %s', async (status, name, retryable) => {
    const { sender } = resend(refusal(status, name));
    await expect(sender.send(message)).rejects.toMatchObject({
      name: 'EmailSendError',
      code: `${String(status)} ${name}`,
      retryable,
    });
  });

  it('sends an email whose text changed under a key of the new text, if it may arrive twice', async () => {
    // As Resend: a key stands for the first content it came with.
    const taken = new Map<string, string>();
    const provider = resend((init) => {
      const key = new Headers(init?.headers).get('idempotency-key') ?? '';
      const body = typeof init?.body === 'string' ? init.body : '';
      if (taken.has(key) && taken.get(key) !== body) {
        return refusal(409, 'invalid_idempotent_request')();
      }
      taken.set(key, body);
      return Response.json({ id: 'fictional' });
    });
    const changed = { ...message, content: { ...message.content, paragraphs: ['A new text.'] } };
    await provider.sender.send({ ...message, repeatable: true });
    expect(taken.size).toBe(1);
    await provider.sender.send({ ...changed, repeatable: true });
    expect(taken.size).toBe(2);
    // Another attempt of the new text is the same email for Resend: nothing is sent a third time.
    await provider.sender.send({ ...changed, repeatable: true });
    expect(taken.size).toBe(2);
    // An email that holds a secret link, such as an invitation, is given up as before.
    await expect(provider.sender.send(changed)).rejects.toMatchObject({
      code: '409 invalid_idempotent_request',
      retryable: false,
    });
    expect(taken.size).toBe(2);
  });

  it('tries a new key once, and for no other refusal', async () => {
    const conflict = resend(refusal(409, 'invalid_idempotent_request'));
    await expect(conflict.sender.send({ ...message, repeatable: true })).rejects.toMatchObject({
      retryable: false,
    });
    expect(conflict.calls).toHaveLength(2);
    // The email's own key first: a new key for every text would send each retried email twice.
    const keyOf = ({ init }: Call) => new Headers(init.headers).get('idempotency-key');
    const plain = resend(() => Response.json({ id: 'fictional' }));
    await plain.sender.send(message);
    expect(conflict.calls.map(keyOf)[0]).toBe(plain.calls.map(keyOf)[0]);
    expect(conflict.calls.map(keyOf)[1]).not.toBe(plain.calls.map(keyOf)[0]);
    for (const name of ['concurrent_idempotent_requests', 'resource_locked']) {
      const other = resend(refusal(409, name));
      await expect(other.sender.send({ ...message, repeatable: true })).rejects.toThrow();
      expect(other.calls).toHaveLength(1);
    }
  });

  it('says how the second send failed, so that the email is tried again later', async () => {
    const answers = [
      refusal(409, 'invalid_idempotent_request'),
      refusal(429, 'rate_limit_exceeded', { 'retry-after': '7' }),
    ];
    const { sender } = resend(() => answers.shift()?.() ?? Response.json({ id: 'fictional' }));
    await expect(sender.send({ ...message, repeatable: true })).rejects.toMatchObject({
      code: '429 rate_limit_exceeded',
      retryable: true,
      retryAfterMs: 7000,
    });
  });

  it('keeps the pause Resend asks for, and waits an hour for a used-up quota', async () => {
    await expect(
      resend(refusal(429, 'rate_limit_exceeded', { 'retry-after': '7' })).sender.send(message),
    ).rejects.toMatchObject({ retryAfterMs: 7000 });
    await expect(
      resend(refusal(429, 'monthly_quota_exceeded')).sender.send(message),
    ).rejects.toMatchObject({ retryAfterMs: 3_600_000 });
  });

  it('gives neither the address nor the key in an error', async () => {
    for (const answer of [refusal(422, 'invalid_parameter'), refusal(502)]) {
      const error: unknown = await resend(answer)
        .sender.send(message)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      const seen = `${String(error)} ${JSON.stringify(error)}`;
      expect(seen).not.toContain('alice');
      expect(seen).not.toContain(API_KEY);
    }
  });

  it('tries again after a request that got no answer', async () => {
    const { sender } = resend(() => Promise.reject(new TypeError('fetch failed')));
    await expect(sender.send(message)).rejects.toMatchObject({
      code: 'ECONNECTION',
      retryable: true,
    });
  });

  it('gives up waiting for a request that never answers', async () => {
    const { sender } = resend(
      (init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason as Error);
          });
        }),
      20,
    );
    await expect(sender.send(message)).rejects.toMatchObject({
      code: 'ETIMEDOUT',
      retryable: true,
    });
  });
});

describe('the SMTP adapter', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
  });

  /**
   * A mail server that answers RCPT TO with `reply`, refuses every login, and answers everything
   * else with success, each line after `delayMs`.
   */
  async function scripted(reply: string, delayMs = 0): Promise<string> {
    server = createServer((socket) => {
      socket.write('220 test\r\n');
      socket.on('error', () => undefined);
      const answer = (line: string): void => {
        if (line.startsWith('RCPT')) socket.write(`${reply}\r\n`);
        else if (line.startsWith('EHLO')) socket.write('250-test\r\n250 AUTH PLAIN\r\n');
        else if (line.startsWith('AUTH')) socket.write('535 5.7.8 bad login\r\n');
        else if (line.startsWith('QUIT')) socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      };
      socket.on('data', (data) => {
        for (const line of data.toString().split('\r\n').filter(Boolean)) {
          setTimeout(answer, delayMs, line);
        }
      });
    });
    const listening = server;
    await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve));
    return `smtp://127.0.0.1:${String((listening.address() as AddressInfo).port)}`;
  }

  it.each([
    ['550 5.1.1 no such user alice@example.test', false],
    ['451 4.3.0 try again later', true],
  ])('reads the reply "%s" as retryable: %s', async (reply, retryable) => {
    const sender = smtpEmailSender({
      url: await scripted(reply),
      requireTls: false,
      from: 'mail@example.test',
      brand: TEST_BRAND,
    });
    const error: unknown = await sender.send(message).catch((caught: unknown) => caught);
    sender.close();
    expect(error).toMatchObject({ name: 'EmailSendError', retryable });
    expect(String(error)).toContain(reply.slice(0, 3));
    expect(String(error)).not.toContain('alice');
  });

  it('tries again after a refused login: the configuration is wrong, not the email', async () => {
    const url = new URL(await scripted('250 ok'));
    url.username = 'fictional';
    url.password = 'fictional-password';
    const sender = smtpEmailSender({
      url: url.href,
      requireTls: false,
      from: 'mail@example.test',
      brand: TEST_BRAND,
    });
    await expect(sender.send(message)).rejects.toMatchObject({
      code: 'EAUTH 535',
      retryable: true,
    });
    sender.close();
  });

  it('ends a send that a slow server draws out, though each step is in time', async () => {
    const sender = smtpEmailSender({
      url: await scripted('250 ok', 100),
      requireTls: false,
      from: 'mail@example.test',
      brand: TEST_BRAND,
      timeoutMs: 5000,
      deadlineMs: 150,
    });
    await expect(sender.send(message)).rejects.toMatchObject({
      code: 'EDEADLINE',
      retryable: true,
    });
    sender.close();
  });
});

describe('createEmailSender', () => {
  const identity = { from: 'mail@example.test', brand: TEST_BRAND };
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends through the configured provider, and through no other', async () => {
    const fetched = vi.fn(() => Promise.resolve(Response.json({ id: 'fictional' })));
    vi.stubGlobal('fetch', fetched);
    const resendSender = createEmailSender({ name: 'resend', apiKey: API_KEY }, identity);
    await resendSender.send(message);
    resendSender.close();
    expect(fetched).toHaveBeenCalledExactlyOnceWith(RESEND_ENDPOINT, expect.anything());

    let connections = 0;
    const server = createServer((socket) => {
      connections += 1;
      socket.on('error', () => undefined);
      socket.end('421 closing\r\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = String((server.address() as AddressInfo).port);
    const smtpSender = createEmailSender(
      { name: 'smtp', url: `smtp://127.0.0.1:${port}`, requireTls: false },
      identity,
    );
    await expect(smtpSender.send(message)).rejects.toThrow();
    smtpSender.close();
    server.close();
    expect(connections).toBe(1);
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});
