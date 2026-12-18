import { describe, expect, it } from "vitest";
import { serialTick, startTickLoop } from "../../src/schedule/loop.js";
import { logSpy } from "../calls/support.js";

describe("tick loop", () => {
  it("never runs two ticks at once, and catches and logs errors", async () => {
    let release: () => void = () => {};
    let calls = 0;
    const log = logSpy();
    const loop = startTickLoop({
      intervalMs: 60_000, log,
      tick: () => {
        calls++;
        if (calls === 1) return new Promise<void>((r) => (release = r));
        throw new Error("tick failed");
      },
    });
    const first = loop.runOnce();
    await loop.runOnce(); // skipped: the first is still running
    expect(calls).toBe(1);
    release();
    await first;
    await loop.runOnce();
    expect(calls).toBe(2);
    expect(log.lines.filter((l) => l.level === "error")).toHaveLength(1);
    loop.stop();
  });

  it("ticks on its interval until stopped", async () => {
    let calls = 0;
    const loop = startTickLoop({ intervalMs: 5, log: logSpy(), tick: async () => void calls++ });
    await new Promise((r) => setTimeout(r, 40));
    loop.stop();
    const seen = calls;
    expect(seen).toBeGreaterThan(1);
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toBe(seen);
  });

  it("serialTick exposes the run in flight, null when idle", async () => {
    let release: () => void = () => {};
    const run = serialTick(() => new Promise<void>((r) => (release = r)), logSpy());
    expect(run.inFlight()).toBeNull();
    const p = run();
    expect(run.inFlight()).toBe(p);
    release();
    await p;
    expect(run.inFlight()).toBeNull();
  });
});
