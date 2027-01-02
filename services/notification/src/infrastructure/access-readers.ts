// Infrastructure: asks the access service who may still read a tenant's notifications
// (docs/adr/0069), with the service's own identity, as nobody is signed in when an event arrives.
import type { ServiceTokens } from '@workspace/auth';
import {
  MAX_PERMITTED_SUBJECTS,
  permittedSubjectsPath,
  permittedSubjectsResponse,
} from '@workspace/contracts';
import { NOTIFICATIONS_READ, type ReadersAmong } from '../application/notifications.ts';

export interface AccessReadersOptions {
  readonly baseUrl: string;
  readonly tokens: ServiceTokens;
  /** How long one question may take; 2 seconds by default. An event's transaction waits for it. */
  readonly timeoutMs?: number;
  /** For tests. */
  readonly fetch?: typeof fetch;
}

/** The access service gave no answer: the event is tried again. */
export class ReadersUnavailableError extends Error {
  constructor(reason: string, cause?: unknown) {
    super(`The access service did not say who may read: ${reason}`, { cause });
    this.name = 'ReadersUnavailableError';
  }
}

export function accessReaders(options: AccessReadersOptions): ReadersAmong {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const send = options.fetch ?? fetch;

  async function ask(tenantId: string, subjects: readonly string[]): Promise<readonly string[]> {
    const token = await options.tokens.token();
    let response: Response;
    try {
      response = await send(`${baseUrl}${permittedSubjectsPath(tenantId)}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ permission: NOTIFICATIONS_READ, subjects }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 2000),
        redirect: 'error',
      });
    } catch (error) {
      throw new ReadersUnavailableError('request failed', error);
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new ReadersUnavailableError(`status ${String(response.status)}`);
    }
    const parsed = permittedSubjectsResponse.safeParse(
      await response.json().catch(() => undefined),
    );
    if (!parsed.success) throw new ReadersUnavailableError('invalid response');
    return parsed.data.subjects;
  }

  return async (tenantId, subjects) => {
    const readers = new Set<string>();
    for (let start = 0; start < subjects.length; start += MAX_PERMITTED_SUBJECTS) {
      const batch = await ask(tenantId, subjects.slice(start, start + MAX_PERMITTED_SUBJECTS));
      for (const subject of batch) readers.add(subject);
    }
    return readers;
  };
}
