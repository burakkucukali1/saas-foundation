import { ServiceTokenUnavailableError, type ServiceTokens } from '@workspace/auth';
import { describe, expect, it } from 'vitest';
import type { InvitationEmail } from '../src/application/invitations.ts';
import { MembersUnavailableError } from '../src/application/members.ts';
import { httpInvitationMailer } from '../src/infrastructure/http-invitation-mailer.ts';
import { httpWelcomeMailer } from '../src/infrastructure/http-welcome-mailer.ts';
import { ATLAS } from './support/fixtures.ts';

// The request to the notification service for an invitation's email (docs/adr/0035), against a fake
// fetch: what is sent, with which token, and how each answer is read. The notification service's
// own side is tested where it lives.

const SERVICE_TOKEN = 'service-token-of-tenancy';
const serviceTokens: ServiceTokens = { token: () => Promise.resolve(SERVICE_TOKEN) };

const EMAIL: InvitationEmail = {
  to: 'invitee@example.test',
  locale: 'de',
  tenantName: ATLAS.name,
  acceptUrl: 'http://localhost:3000/invitations/accept?token=fictional',
  expiresAt: new Date('2027-01-04T10:00:00.000Z'),
};

function fakeFetch(status: number | Error) {
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const fetchFake: typeof fetch = (input, init) => {
    const url = input instanceof URL ? input.href : input instanceof Request ? input.url : input;
    asked.push({ url, init });
    if (status instanceof Error) return Promise.reject(status);
    return Promise.resolve(new Response(status === 204 ? null : '{}', { status }));
  };
  return { fetch: fetchFake, asked };
}

describe('the invitation email', () => {
  it("is posted to the notification service with this service's own token, and nothing stored", async () => {
    const { fetch, asked } = fakeFetch(204);
    const mailer = httpInvitationMailer({
      notificationUrl: 'http://notification.test:3000/',
      serviceTokens,
      fetch,
    });
    await mailer.send(ATLAS.id, EMAIL);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toBe(
      `http://notification.test:3000/tenants/${ATLAS.id}/invitation-emails`,
    );
    const init = asked[0]?.init;
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${SERVICE_TOKEN}`);
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    expect(body).toEqual({
      ...EMAIL,
      expiresAt: '2027-01-04T10:00:00.000Z',
    });
  });

  it.each([[403], [503], [500], [new Error('fictional network failure')]])(
    'reads %s as an email not sent',
    async (status) => {
      const mailer = httpInvitationMailer({
        notificationUrl: 'http://notification.test',
        serviceTokens,
        fetch: fakeFetch(status).fetch,
      });
      await expect(mailer.send(ATLAS.id, EMAIL)).rejects.toThrow(MembersUnavailableError);
    },
  );

  it("posts a self-service tenant's welcome email the same way (docs/adr/0039)", async () => {
    const { fetch, asked } = fakeFetch(204);
    const mailer = httpWelcomeMailer({
      notificationUrl: 'http://notification.test',
      serviceTokens,
      fetch,
    });
    const welcome = { to: 'owner@example.test', locale: 'en', tenantName: ATLAS.name } as const;
    await mailer.send(ATLAS.id, welcome);
    expect(asked[0]?.url).toBe(`http://notification.test/tenants/${ATLAS.id}/welcome-emails`);
    const init = asked[0]?.init;
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${SERVICE_TOKEN}`);
    expect(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined).toEqual(welcome);
    const failing = httpWelcomeMailer({
      notificationUrl: 'http://notification.test',
      serviceTokens,
      fetch: fakeFetch(503).fetch,
    });
    await expect(failing.send(ATLAS.id, welcome)).rejects.toThrow(MembersUnavailableError);
  });

  it('gives up on a notification service that does not answer within the time set', async () => {
    // Answers only when the request is aborted, as a hanging service does.
    const hanging: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation timed out.', 'TimeoutError'));
        });
      });
    const mailer = httpWelcomeMailer({
      notificationUrl: 'http://notification.test',
      serviceTokens,
      timeoutMs: 20,
      fetch: hanging,
    });
    await expect(
      mailer.send(ATLAS.id, { to: 'owner@example.test', locale: 'en', tenantName: ATLAS.name }),
    ).rejects.toThrow('send the welcome email: request failed');
  });

  it('asks nothing, and fails closed, without a token of its own', async () => {
    const { fetch, asked } = fakeFetch(204);
    const mailer = httpInvitationMailer({
      notificationUrl: 'http://notification.test',
      serviceTokens: {
        token: () => Promise.reject(new ServiceTokenUnavailableError('no secret')),
      },
      fetch,
    });
    await expect(mailer.send(ATLAS.id, EMAIL)).rejects.toThrow(MembersUnavailableError);
    expect(asked).toEqual([]);
  });
});
