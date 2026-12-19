import { describe, expect, it } from 'vitest';
import type { DispatchReport } from '../src/application/notifications.ts';
import { startEmailDispatcher } from '../src/presentation/jobs/email-dispatcher.ts';

const NOTHING: DispatchReport = { sent: 0, retrying: 0, failed: 0, errors: 0 };

type Calls = unknown[][];

/** A logger that keeps the arguments of each call, by level. */
function logger(): {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  readonly calls: { readonly info: Calls; readonly warn: Calls; readonly error: Calls };
} {
  const calls = { info: [] as Calls, warn: [] as Calls, error: [] as Calls };
  return {
    calls,
    info: (...args) => calls.info.push(args),
    warn: (...args) => calls.warn.push(args),
    error: (...args) => calls.error.push(args),
  };
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('startEmailDispatcher', () => {
  it('runs rounds one after another, with the pause between them', async () => {
    let rounds = 0;
    const log = logger();
    const dispatcher = startEmailDispatcher({
      round: () => {
        rounds += 1;
        return Promise.resolve(NOTHING);
      },
      intervalMs: 10,
      logger: log,
    });
    await until(() => rounds >= 3);
    await dispatcher.stop();
    // Quiet rounds are not logged.
    expect(log.calls.info).toEqual([]);
  });

  it('logs the rounds that did something, and warns about emails given up', async () => {
    const log = logger();
    const reports: DispatchReport[] = [
      { sent: 2, retrying: 1, failed: 0, errors: 0 },
      { sent: 0, retrying: 0, failed: 1, errors: 0 },
      { sent: 0, retrying: 0, failed: 0, errors: 1 },
    ];
    const dispatcher = startEmailDispatcher({
      round: () => Promise.resolve(reports.shift() ?? NOTHING),
      intervalMs: 1,
      logger: log,
    });
    await until(() => reports.length === 0 && log.calls.warn.length > 1);
    await dispatcher.stop();
    expect(log.calls.info).toContainEqual([
      { sent: 2, retrying: 1, failed: 0, errors: 0 },
      'email dispatch round',
    ]);
    expect(log.calls.warn).toContainEqual([
      { sent: 0, retrying: 0, failed: 1, errors: 0 },
      'emails given up after the last attempt',
    ]);
    expect(log.calls.warn).toContainEqual([
      { sent: 0, retrying: 0, failed: 0, errors: 1 },
      'emails that could not be attempted',
    ]);
  });

  it('goes on after a failed round, logging only the kind of error', async () => {
    const log = logger();
    let rounds = 0;
    const dispatcher = startEmailDispatcher({
      round: () => {
        rounds += 1;
        return rounds === 1
          ? Promise.reject(new TypeError('connect to postgres://user:secret@db failed'))
          : Promise.resolve(NOTHING);
      },
      intervalMs: 1,
      logger: log,
    });
    await until(() => rounds >= 2);
    await dispatcher.stop();
    expect(log.calls.error).toContainEqual([{ error: 'TypeError' }, 'email dispatch round failed']);
    expect(JSON.stringify(log.calls.error)).not.toContain('secret');
  });

  it('stops at once during the pause, and waits for a round in progress', async () => {
    let finish: (() => void) | undefined;
    let rounds = 0;
    const dispatcher = startEmailDispatcher({
      round: () => {
        rounds += 1;
        return new Promise<DispatchReport>((resolve) => {
          finish = () => {
            resolve(NOTHING);
          };
        });
      },
      intervalMs: 60_000,
      logger: logger(),
    });
    await until(() => finish !== undefined);
    let stopped = false;
    const stopping = dispatcher.stop().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);
    finish?.();
    await stopping;
    expect(stopped).toBe(true);
    expect(rounds).toBe(1);
  });
});
