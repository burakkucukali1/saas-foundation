// Infrastructure: the tokens of unsubscribe links (docs/adr/0069), signed with HMAC-SHA256. Nothing is
// stored: the signature says the service made it. The content is readable to whoever has the email, so it
// holds ids only.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { UnsubscribeTokens } from '../application/unsubscribe.ts';

/** Signed with the payload, so that no other token made with the same secret would pass. */
const PURPOSE = 'unsubscribe.v1';

/** Tenant, subject and expiry (seconds), short because they go into a link. */
const payload = z.strictObject({
  t: z.uuid(),
  s: z.string().min(1).max(255),
  e: z.number().int().positive(),
});

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function hmacUnsubscribeTokens(secret: string): UnsubscribeTokens {
  const sign = (body: string): Buffer =>
    createHmac('sha256', secret).update(`${PURPOSE}.${body}`).digest();
  return {
    issue({ tenantId, subject }, expiresAt) {
      const claim = { t: tenantId, s: subject, e: Math.floor(expiresAt.getTime() / 1000) };
      const body = Buffer.from(JSON.stringify(claim)).toString('base64url');
      return `${body}.${sign(body).toString('base64url')}`;
    },
    read(token, now) {
      const [body = '', signature = '', ...rest] = token.split('.');
      if (rest.length > 0) return undefined;
      const given = Buffer.from(signature, 'base64url');
      const expected = sign(body);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
      const claim = payload.safeParse(parseJson(Buffer.from(body, 'base64url').toString('utf8')));
      if (!claim.success || claim.data.e * 1000 <= now.getTime()) return undefined;
      return { tenantId: claim.data.t, subject: claim.data.s };
    },
  };
}
