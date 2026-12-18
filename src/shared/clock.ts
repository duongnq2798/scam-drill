/** Time types shared by the scheduler and telephony. */
export interface Timer {
  cancel(): void;
}

/** Injected everywhere the coordinator needs time, so tests and SIM runs never wait on the wall clock. */
export interface Clock {
  now(): Date;
  /** Calls `fn` at `at` (immediately on the next tick if `at` has passed). */
  setTimer(at: Date, fn: () => void | Promise<void>): Timer;
}

/** The wall clock. A timer callback that throws or rejects is reported to `onError`, never left unhandled. */
export function systemClock(o: { onError?: (err: unknown) => void } = {}): Clock {
  return {
    now: () => new Date(),
    setTimer(at, fn) {
      const t = setTimeout(() => {
        Promise.resolve().then(fn).catch((err: unknown) => o.onError?.(err));
      }, Math.max(0, at.getTime() - Date.now()));
      t.unref?.();
      return { cancel: () => clearTimeout(t) };
    },
  };
}
