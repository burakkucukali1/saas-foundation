// Infrastructure: the email channel over Resend's HTTP API (https://resend.com/docs/api-reference).
// One endpoint is used, so it is called with fetch rather than through Resend's SDK: the timeout,
// the idempotency key and the errors stay in our hands, and no dependency is added (docs/adr/0048).
import { createHash } from 'node:crypto';
import { renderEmailLayout, type EmailBrand } from '@workspace/email-layout';
import { z } from 'zod';
import { EmailSendError, type EmailSender } from '../application/email-sender.ts';
import { unsubscribeHeaders } from './unsubscribe-headers.ts';

export const RESEND_ENDPOINT = 'https://api.resend.com/emails';

export interface ResendOptions {
  /** A secret: it goes into the request's header and nowhere else. */
  readonly apiKey: string;
  /** The sender address of every email, of a domain verified at Resend. */
  readonly from: string;
  readonly brand: EmailBrand;
  /**
   * How long one request may take; 10 s by default. An email can take two (docs/adr/0070), inside the
   * transaction of its row, which PostgreSQL ends after 60 s.
   */
  readonly timeoutMs?: number;
  /** For tests. */
  readonly fetch?: typeof fetch;
}

export interface ResendEmailSender extends EmailSender {
  close(): void;
}

const errorBody = z.object({ name: z.string().regex(/^[a-z][a-z0-9_]{0,48}$/) });

/** Conflicts that pass: the same email is being sent right now, or a resource is locked. */
const PASSING_CONFLICTS: ReadonlySet<string> = new Set([
  'concurrent_idempotent_requests',
  'resource_locked',
]);

/**
 * The key was used for other content: an attempt whose answer was lost, and a new version of the
 * service that writes the email differently. Resend keeps a key for 24 hours.
 */
const CONTENT_CHANGED = '409 invalid_idempotent_request';

/** A used-up daily or monthly quota comes back in hours, not seconds. */
const QUOTA_RETRY_MS = 3_600_000;

/**
 * Whether another attempt can help. A refused key or domain (401, 403) is fixed in the
 * configuration, and the emails are then sent; a refused address or content (400, 422) is not.
 */
function retryable(status: number, name: string | undefined): boolean {
  if (status === 401 || status === 403 || status === 408 || status === 429) return true;
  if (status === 409) return name !== undefined && PASSING_CONFLICTS.has(name);
  return status >= 500;
}

/** `retry-after` in whole seconds, as Resend sends it. */
function retryAfterMs(response: Response, name: string | undefined): number | undefined {
  const header = response.headers.get('retry-after');
  if (header !== null && /^\d{1,6}$/.test(header)) return Number(header) * 1000;
  return name?.endsWith('_quota_exceeded') === true ? QUOTA_RETRY_MS : undefined;
}

async function refusal(response: Response): Promise<EmailSendError> {
  // The error's name only: its message may repeat the address.
  const body: unknown = await response.json().catch(() => undefined);
  const name = errorBody.safeParse(body).data?.name;
  const { status } = response;
  return new EmailSendError(name === undefined ? String(status) : `${String(status)} ${name}`, {
    retryable: retryable(status, name),
    retryAfterMs: retryAfterMs(response, name),
  });
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A display name as a quoted string, so that no character of it ends the name (RFC 5322). */
function sender(productName: string, address: string): string {
  return `"${productName.replace(/["\\]/g, '')}" <${address}>`;
}

export function resendEmailSender(options: ResendOptions): ResendEmailSender {
  const request = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  async function post(body: string, key: string): Promise<void> {
    let response: Response;
    try {
      response = await request(RESEND_ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          'content-type': 'application/json',
          // Hashed: Resend takes at most 256 characters, and needs none of our identifiers.
          'idempotency-key': sha256(key),
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new EmailSendError(timedOut ? 'ETIMEDOUT' : 'ECONNECTION', { retryable: true });
    }
    if (!response.ok) throw await refusal(response);
    await response.body?.cancel();
  }

  return {
    async send(message) {
      const { html, text } = renderEmailLayout(message.content, options.brand);
      const body = JSON.stringify({
        from: sender(options.brand.productName, options.from),
        to: [message.to],
        subject: message.content.subject,
        html,
        text,
        headers: unsubscribeHeaders(message.unsubscribeUrl),
      });
      try {
        await post(body, message.idempotencyKey);
      } catch (error) {
        const changed = error instanceof EmailSendError && error.code === CONTENT_CHANGED;
        if (!changed || message.repeatable !== true) throw error;
        // A key of this content: every later attempt with it is again the same one for Resend.
        await post(body, `${message.idempotencyKey}/${sha256(body)}`);
      }
    },
    close() {
      // Nothing to close: each email is one request.
    },
  };
}
