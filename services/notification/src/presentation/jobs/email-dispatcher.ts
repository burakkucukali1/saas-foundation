// Presentation for time: runs one queue's rounds (application/email-sender.ts dispatchQueue). A failed
// round is logged and the next one runs after the pause; nothing it does is lost (the deliveries
// stay due).
import type { Logger } from '@workspace/logger';
import type { DispatchReport } from '../../application/email-sender.ts';
import { startRounds, type Rounds } from './rounds.ts';

export interface EmailDispatcherOptions {
  readonly round: () => Promise<DispatchReport>;
  readonly intervalMs: number;
  readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>;
}

export function startEmailDispatcher(options: EmailDispatcherOptions): Rounds {
  const { logger } = options;
  return startRounds({
    intervalMs: options.intervalMs,
    async round() {
      try {
        const report = await options.round();
        if (report.sent + report.retrying + report.failed + report.errors > 0) {
          logger.info(report, 'email dispatch round');
        }
        if (report.failed > 0) logger.warn(report, 'emails given up');
        if (report.errors > 0) logger.warn(report, 'emails that could not be attempted');
      } catch (error) {
        logger.error(
          { error: error instanceof Error ? error.name : 'unknown' },
          'email dispatch round failed',
        );
      }
    },
  });
}
