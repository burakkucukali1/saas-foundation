// Presentation for time: runs rounds of work one after another, with a pause between them, until it is
// stopped. Used by the email dispatcher and the security notices.

export interface Rounds {
  /** Waits for the round in progress, then stops. */
  stop(): Promise<void>;
}

/** `round` handles its own failures: one that rejects is a bug, and ends the loop. */
export function startRounds(options: {
  readonly round: () => Promise<void>;
  readonly intervalMs: number;
}): Rounds {
  const state = { stopped: false };
  // A function, so the check after each await reads the current value.
  const stopping = (): boolean => state.stopped;
  let timer: NodeJS.Timeout | undefined;
  let wake: (() => void) | undefined;

  async function loop(): Promise<void> {
    while (!state.stopped) {
      await options.round();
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
