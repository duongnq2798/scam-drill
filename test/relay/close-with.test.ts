import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FakeStep } from "../../src/llm/fake.js";
import { RelaySession, type SessionControl } from "../../src/relay/session.js";
import { ScriptedEngine } from "../support/scripted-engine.js";

class FakeSocket extends EventEmitter {
  sent: Record<string, unknown>[] = [];
  send(d: string) { this.sent.push(JSON.parse(d) as Record<string, unknown>); }
  close() { this.emit("close"); }
  frame(o: unknown) { this.emit("message", Buffer.from(JSON.stringify(o))); }
}
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
afterEach(() => vi.useRealTimers());

describe("closeWith", () => {
  it("mutes an in-flight turn, speaks the closing line, and ends once it has played", async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    let control!: SessionControl;
    new RelaySession({
      socket, log,
      createEngine: async (_setup, speaker, requestEnd, c) => {
        control = c;
        return new ScriptedEngine([{ text: ["Sure, ", "let me ", "check ", "that ", "for ", "you."], delayMs: 200 }], { speaker, requestEnd });
      },
    });
    socket.frame({ type: "setup", sessionId: "VX1", callSid: "CA1", customParameters: { callId: "c" } });
    await vi.advanceTimersByTimeAsync(1);
    expect(control.callSid).toBe("CA1");
    socket.frame({ type: "prompt", voicePrompt: "yes I can", last: true });
    await vi.advanceTimersByTimeAsync(450); // two tokens out
    const closing = "The drill is over now. Thanks for picking up, bye!";
    control.closeWith(closing, "lost_race");
    await vi.advanceTimersByTimeAsync(8000);
    const after = socket.sent.slice(socket.sent.findIndex((m) => typeof m.token === "string" && (m.token as string).includes("The drill is over")) + 1);
    expect(after.filter((m) => m.type === "text")).toEqual([]);
    expect(after.at(-1)).toMatchObject({ type: "end" });
    expect(JSON.parse(String((after.at(-1) as { handoffData: string }).handoffData))).toMatchObject({ reason: "lost_race" });
  });

  function rig(steps: FakeStep[] = [{ text: ["Hi."] }]) {
    const socket = new FakeSocket();
    let control!: SessionControl;
    new RelaySession({
      socket, log,
      createEngine: async (_s, speaker, requestEnd, c) => {
        control = c;
        return new ScriptedEngine(steps, { speaker, requestEnd });
      },
    });
    socket.frame({ type: "setup", sessionId: "VX1", callSid: "CA1", customParameters: { callId: "c" } });
    return { socket, ctl: () => control };
  }
  const ends = (socket: FakeSocket) => socket.sent.filter((m) => m.type === "end");

  it("never clips a closing line: waits len*70+600 ms, and a very long line still ends by maxCloseMs", async () => {
    vi.useFakeTimers();
    const a = rig();
    await vi.advanceTimersByTimeAsync(1);
    const line = "x".repeat(79);
    a.ctl().closeWith(line, "lost_race");
    await vi.advanceTimersByTimeAsync(79 * 70 + 600 - 1);
    expect(ends(a.socket)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ends(a.socket)).toHaveLength(1);
    const b = rig();
    await vi.advanceTimersByTimeAsync(1);
    b.ctl().closeWith("y".repeat(400), "lost_race");
    await vi.advanceTimersByTimeAsync(7999);
    expect(ends(b.socket)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ends(b.socket)).toHaveLength(1);
  });

  it("a second closeWith speaks nothing more", async () => {
    vi.useFakeTimers();
    const a = rig();
    await vi.advanceTimersByTimeAsync(1);
    a.ctl().closeWith("First line.", "lost_race");
    a.ctl().closeWith("Second line.", "drill_over");
    await vi.advanceTimersByTimeAsync(9000);
    expect(a.socket.sent.filter((m) => m.type === "text").map((m) => m.token)).toEqual([" First line."]);
    expect(ends(a.socket)).toHaveLength(1);
  });

  it("is a no-op once the agent's own goodbye is already ending the call", async () => {
    vi.useFakeTimers();
    const a = rig([{ text: ["Bye now."], toolCalls: [{ id: "t1", name: "end_call", input: { outcome: "done" } }] }, { text: [] }]);
    await vi.advanceTimersByTimeAsync(1);
    a.socket.frame({ type: "prompt", voicePrompt: "ok bye", last: true });
    await vi.advanceTimersByTimeAsync(10);
    a.ctl().closeWith("Too late line.", "lost_race");
    await vi.advanceTimersByTimeAsync(9000);
    const texts = a.socket.sent.filter((m) => m.type === "text").map((m) => String(m.token));
    expect(texts.some((t) => t.includes("Too late"))).toBe(false);
    expect(ends(a.socket)).toHaveLength(1);
    expect(JSON.parse(String((ends(a.socket)[0] as { handoffData: string }).handoffData)).reason).not.toBe("lost_race");
  });
});
