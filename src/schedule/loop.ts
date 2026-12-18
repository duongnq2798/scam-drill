import type { MiniLog } from "../relay/session.js";

/**
 * Wraps a tick so two runs never overlap (a run asked for while one is running returns at once) and errors are caught and
 * logged. The loop and any manual run share one wrapper, so they never overlap either.
 */
export type SerialTick = (() => Promise<void>) & {
  /** The run in flight (it never rejects), or null when idle: shutdown waits for it so a placement is never cut in half. */
  inFlight(): Promise<void> | null;
};

export function serialTick(tick: () => unknown, log: MiniLog): SerialTick {
  let current: Promise<void> | null = null;
  const run = (): Promise<void> => {
    if (current) return Promise.resolve();
    current = (async () => {
      try {
        await tick();
      } catch (err) {
        log.error({ err: err instanceof Error ? err.message : "error" }, "scheduler tick failed");
      } finally {
        current = null;
      }
    })();
    return current;
  };
  return Object.assign(run, { inFlight: () => current });
}

export interface TickLoop {
  /** Runs one tick now, unless one is already running (then it returns at once). Never throws. */
  runOnce(): Promise<void>;
  /** Stops the interval; a running tick finishes on its own. */
  stop(): void;
}

/** Calls `tick` (through serialTick) every `intervalMs` on an unref'd interval, so it never keeps the process alive. */
export function startTickLoop(o: { tick: () => unknown; intervalMs: number; log: MiniLog }): TickLoop {
  const runOnce = serialTick(o.tick, o.log);
  let stopped = false;
  const timer = setInterval(() => void (stopped ? undefined : runOnce()), o.intervalMs);
  timer.unref?.();
  return {
    runOnce: () => (stopped ? Promise.resolve() : runOnce()),
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
