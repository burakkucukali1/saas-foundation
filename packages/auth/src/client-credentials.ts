// Access tokens of a service's own identity, from Keycloak's token endpoint with the client
// credentials grant (RFC 6749 section 4.4; docs/adr/0034). A token is kept until shortly before it
// expires, and callers at the same time share one request. The client secret goes in the request
// body only (client_secret_post), never into a URL, a log or an error.
import { z } from 'zod';

const tokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  token_type: z.string().regex(/^bearer$/i),
});

/** No token could be had: the token endpoint failed or refused. Not the caller's fault (503). */
export class ServiceTokenUnavailableError extends Error {
  constructor(reason: string, cause?: unknown) {
    super(`Service token unavailable: ${reason}`, { cause });
    this.name = 'ServiceTokenUnavailableError';
  }
}

export interface ClientCredentialsOptions {
  /** `<keycloak>/realms/<realm>`, as for verification. */
  readonly issuer: string;
  readonly clientId: string;
  /** A secret: never logged. */
  readonly clientSecret: string;
  /** How long to wait for the token endpoint; 5 seconds by default. */
  readonly timeoutMs?: number;
  /** For tests. */
  readonly fetch?: typeof fetch;
  /** For tests. */
  readonly now?: () => number;
}

export interface ServiceTokens {
  /** A valid access token of the service; throws ServiceTokenUnavailableError. */
  token(): Promise<string>;
}

/** How long before its expiry a token is replaced: 30 s, or half its life when that is shorter. */
function renewalMarginMs(expiresInSeconds: number): number {
  return Math.min(30_000, (expiresInSeconds * 1000) / 2);
}

export function clientCredentialsTokens(options: ClientCredentialsOptions): ServiceTokens {
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 5000;
  const endpoint = new URL(`${options.issuer.replace(/\/+$/, '')}/protocol/openid-connect/token`);
  let cached: { readonly token: string; readonly renewAt: number } | undefined;
  let pending: Promise<string> | undefined;

  async function request(): Promise<string> {
    let response: Response;
    try {
      response = await send(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: options.clientId,
          client_secret: options.clientSecret,
        }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (error) {
      throw new ServiceTokenUnavailableError('request failed', error);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ServiceTokenUnavailableError(`status ${String(response.status)}`);
    }
    const parsed = tokenResponse.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new ServiceTokenUnavailableError('invalid response');
    const issuedAt = now();
    cached = {
      token: parsed.data.access_token,
      renewAt: issuedAt + parsed.data.expires_in * 1000 - renewalMarginMs(parsed.data.expires_in),
    };
    return cached.token;
  }

  return {
    async token() {
      if (cached !== undefined && now() < cached.renewAt) return cached.token;
      pending ??= request().finally(() => {
        pending = undefined;
      });
      return pending;
    },
  };
}
