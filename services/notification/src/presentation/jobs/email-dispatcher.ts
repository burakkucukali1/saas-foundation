// Presentation for time: runs the dispatcher's rounds (application/notifications.ts dispatchDue) one
// after another, with a pause between them, until it is stopped. A failed round is logged and the
// next one runs after the pause; nothing it does is lost (the deliveries stay due).
import type { Logger } from '@workspace/logger';
import type { DispatchReport } from '../../application/notifications.ts';

export interface EmailDispatcher {
  /** Waits for the round in progress, then stops. */
  stop(): Promise<void>;
}

export interface EmailDispatcherOptions {
  readonly round: () => Promise<DispatchReport>;
  readonly intervalMs: number;
  readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>;
}

export function startEmailDispatcher(options: EmailDispatcherOptions): EmailDispatcher {
  const state = { stopped: false };
  // A function, so the check after each await reads the current value.
  const stopping = (): boolean => state.stopped;
  let timer: NodeJS.Timeout | undefined;
  let wake: (() => void) | undefined;

  async function loop(): Promise<void> {
    while (!state.stopped) {
      try {
        const report = await options.round();
        if (report.sent + report.retrying + report.failed + report.errors > 0) {
          options.logger.info(report, 'email dispatch round');
        }
        if (report.failed > 0)
          options.logger.warn(report, 'emails given up after the last attempt');
        if (report.errors > 0) options.logger.warn(report, 'emails that could not be attempted');
      } catch (error) {
        options.logger.error(
          { error: error instanceof Error ? error.name : 'unknown' },
          'email dispatch round failed',
        );
      }
      if (stopping()) break;
      await new Promise<void>((resolve) => {
        wake = resolve;
        timer = setTimeout(resolve, options.intervalMs);
      });
    }
  }

  const running = loop();
  return {
    async stop() {
      state.stopped = true;
      clearTimeout(timer);
      wake?.();
      await running;
    },
  };
}
