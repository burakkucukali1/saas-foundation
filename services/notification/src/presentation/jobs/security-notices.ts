// Presentation for time: the rounds that turn account changes into emails (docs/adr/0053). Keycloak
// being away is said once, and once more when it is back, not in every round. Another kind of failure
// is said again.
import type { Logger } from '@workspace/logger';
import type { SecurityNotices } from '../../application/security-notices.ts';
import { startRounds, type Rounds } from './rounds.ts';

export function startSecurityNotices(options: {
  readonly notices: SecurityNotices;
  readonly intervalMs: number;
  readonly logger: Pick<Logger, 'info' | 'error'>;
}): Rounds {
  const { notices, logger } = options;
  let failing: string | undefined;
  function failed(error: string): void {
    if (failing !== error) {
      logger.error({ error }, 'security notices could not be queued; trying again');
    }
    failing = error;
  }
  return startRounds({
    intervalMs: options.intervalMs,
    async round() {
      try {
        const report = await notices.round();
        if (report.queued > 0) logger.info(report, 'security notices queued');
        if (report.errors > 0) {
          failed('some changes');
          return;
        }
        if (failing !== undefined) logger.info({}, 'security notices are queued again');
        failing = undefined;
      } catch (error) {
        failed(error instanceof Error ? error.name : 'unknown');
      }
    },
  });
}
