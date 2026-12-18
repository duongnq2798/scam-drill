import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeStep } from "../../src/llm/fake.js";
import type { Speaker } from "../../src/relay/engine.js";
import { RelaySession, type EngineFactory, type SessionTiming } from "../../src/relay/session.js";
import { ScriptedEngine } from "../support/scripted-engine.js";

class FakeSocket extends EventEmitter {
  sent: Record<string, unknown>[] = [];
  closed = false;
  send(data: string) { this.sent.push(JSON.parse(data) as Record<string, unknown>); }
  close() { this.closed = true; this.emit("close"); }
  frame(obj: unknown) { this.emit("message", Buffer.from(typeof obj === "string" ? obj : JSON.stringify(obj))); }
}

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
let socket: FakeSocket;
let engines: ScriptedEngine[];
let speakers: Speaker[];

beforeEach(() => {
  socket = new FakeSocket();
  engines = [];
  speakers = [];
});
afterEach(() => vi.useRealTimers());

function factory(steps: FakeStep[]): EngineFactory {
  return async (setup, speaker, requestEnd) => {
    if (setup.customParameters?.callId !== "call_1") return null;
    const engine = new ScriptedEngine(steps, { speaker, requestEnd, greeting: "Hi Mai" });
    engines.push(engine);
    speakers.push(speaker);
    return engine;
  };
}
const setup = { type: "setup", sessionId: "VX1", callSid: "CA1", customParameters: { callId: "call_1" } };
const flush = () => new Promise((r) => setTimeout(r, 5));

describe("RelaySession", () => {
  it("answers a prompt with streamed text tokens", async () => {
    new RelaySession({ socket, createEngine: factory([{ text: ["Sorry ", "to hear."] }]), log });
    socket.frame(setup);
    await flush();
    socket.frame({ type: "prompt", voicePrompt: "I'm sick", last: true });
    await flush();
    expect(socket.sent).toEqual([
      { type: "text", token: "Sorry ", last: false },
      { type: "text", token: "to hear.", last: false },
      { type: "text", token: "", last: true },
    ]);
  });

  it("ignores prompts before setup and frames after close", async () => {
    new RelaySession({ socket, createEngine: factory([{ text: ["x"] }]), log });
    socket.frame({ type: "prompt", voicePrompt: "early", last: true });
    await flush();
    expect(socket.sent).toEqual([]);
    socket.frame(setup);
    await flush();
    socket.close();
    socket.frame({ type: "prompt", voicePrompt: "late", last: true });
    await flush();
    expect(socket.sent).toEqual([]);
  });

  it("closes the socket for an unknown call", async () => {
    new RelaySession({ socket, createEngine: factory([]), log });
    socket.frame({ ...setup, customParameters: { callId: "nope" } });
    await flush();
    expect(socket.closed).toBe(true);
  });

  it("ignores malformed frames and closes after 10 in a row", async () => {
    new RelaySession({ socket, createEngine: factory([]), log });
    for (let i = 0; i < 9; i++) socket.frame("{bad");
    expect(socket.closed).toBe(false);
    socket.frame("{bad");
    expect(socket.closed).toBe(true);
  });

  it("accumulates partial prompts until last=true", async () => {
    const steps: FakeStep[] = [{ text: ["ok"] }];
    const llmFactory = factory(steps);
    let seen = "";
    new RelaySession({
      socket, log,
      createEngine: async (s, sp, re, c) => {
        const e = await llmFactory(s, sp, re, c);
        const orig = e!.handleUtterance.bind(e);
        e!.handleUtterance = (t: string) => { seen = t; return orig(t); };
        return e;
      },
    });
    socket.frame(setup);
    await flush();
    socket.frame({ type: "prompt", voicePrompt: "I can't ", last: false });
    socket.frame({ type: "prompt", voicePrompt: "make it", last: true });
    await flush();
    expect(seen).toBe("I can't make it");
  });

  it("sends end after the goodbye when end_call is requested", async () => {
    new RelaySession({
      socket, log, timing: { msPerChar: 0 },
      createEngine: factory([{ text: ["Bye Mai."], toolCalls: [{ id: "t1", name: "end_call", input: { outcome: "done" } }] }, { text: [] }]),
    });
    socket.frame(setup);
    await flush();
    socket.frame({ type: "prompt", voicePrompt: "thanks", last: true });
    await vi.waitFor(() => expect(socket.sent.at(-1)).toMatchObject({ type: "end" }));
    const end = socket.sent.at(-1);
    expect(JSON.parse(String(end?.handoffData))).toEqual({ reason: "done" });
  });

  it("reprompts after silence, then ends the call", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 0, hardEndGraceMs: 500 },
      createEngine: factory([{ text: ["Hi?"] }, { text: ["Still there?"] }, { text: ["Bye."] }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "hello", last: true });
    await vi.advanceTimersByTimeAsync(5);
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket.sent.map((m) => m.token).join("")).toContain("Still there?");
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket.sent.map((m) => m.token).join("")).toContain("Bye.");
    expect(socket.sent.at(-1)).toMatchObject({ type: "end" });
    expect(JSON.parse(String(socket.sent.at(-1)?.handoffData))).toEqual({ reason: "silence" });
  });

  it("marks only the wrap-up prompts with wrapUp: the first silence check is not one", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 0, hardEndGraceMs: 500 },
      createEngine: factory([{ text: ["Hi?"] }, { text: ["Still there?"] }, { text: ["Bye."] }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "hello", last: true });
    await vi.advanceTimersByTimeAsync(2010);
    expect(engines[0]?.utterances.map((u) => [u.synthetic, u.wrapUp ?? false])).toEqual([[false, false], [true, false], [true, true]]);
  });

  it("marks the time-limit prompt with wrapUp", async () => {
    vi.useFakeTimers();
    new RelaySession({ socket, log, timing: { maxCallMs: 1000, silenceMs: 60_000, msPerChar: 0 }, createEngine: factory([{ text: ["Bye."] }]) });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(1010);
    expect(engines[0]?.utterances).toEqual([{ text: expect.stringContaining("time limit") as unknown as string, synthetic: true, wrapUp: true }]);
  });

  it("a line spoken while waiting (the offer after the AMD verdict) restarts the silence clock from its end", async () => {
    vi.useFakeTimers();
    let engine!: ScriptedEngine;
    const make = factory([{ text: ["Still there?"] }]);
    new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 100 },
      createEngine: async (...args) => { engine = (await make(...args)) as ScriptedEngine; return engine; },
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5); // "Hi Mai" (6 chars): the first silence check is due 600 + 1000 ms after setup
    await vi.advanceTimersByTimeAsync(1000);
    speakers[0]!.say("Can you take it?", true); // 16 chars: plays for 1600 ms
    await vi.advanceTimersByTimeAsync(2000);
    expect(socket.sent.map((m) => m.token).join("")).not.toContain("Still there?"); // no check-in over the line
    await vi.advanceTimersByTimeAsync(700);
    expect(socket.sent.map((m) => m.token).join("")).toContain("Still there?");
  });

  it("ends the call by backstop if the wrap-up turn never finishes", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 0, hardEndGraceMs: 500, maxCallMs: 2000 },
      createEngine: factory([{ text: ["Hi?"] }, { text: ["a", "b", "c", "d", "e", "f", "g", "h"], delayMs: 1000 }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "hello", last: true });
    await vi.advanceTimersByTimeAsync(5);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(600);
    expect(socket.sent.at(-1)).toMatchObject({ type: "end" });
    expect(JSON.parse(String(socket.sent.at(-1)?.handoffData))).toEqual({ reason: "time_limit" });
  });

  it("checks on a caller who says nothing after the greeting, then ends gracefully", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 10, hardEndGraceMs: 5000, maxCallMs: 100000 },
      createEngine: factory([{ text: ["Still there?"] }, { text: ["Bye."] }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(1); // engine set up; greeting "Hi Mai" = 6 chars -> 60 ms + 1000 ms
    await vi.advanceTimersByTimeAsync(1050);
    expect(socket.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(socket.sent.map((m) => m.token).join("")).toBe("Still there?");
    // Nudge fired at ~1060 ms (now ~1071 ms); "Still there?" = 12 chars -> next check 120 + 1000 ms later (~2180 ms).
    await vi.advanceTimersByTimeAsync(1090);
    expect(socket.sent.map((m) => m.token).join("")).not.toContain("Bye.");
    await vi.advanceTimersByTimeAsync(30);
    expect(socket.sent.map((m) => m.token).join("")).toContain("Bye.");
    expect(socket.sent.some((m) => m.type === "end")).toBe(false); // goodbye still playing (4 chars -> 40 ms)
    await vi.advanceTimersByTimeAsync(50);
    expect(socket.sent.at(-1)).toMatchObject({ type: "end" });
    expect(JSON.parse(String(socket.sent.at(-1)?.handoffData))).toEqual({ reason: "silence" });
    expect(engines[0]!.utterances.map((u) => u.synthetic)).toEqual([true, true]);
  });

  it("waits for the goodbye to play before sending end, capped", async () => {
    vi.useFakeTimers();
    const longBye = "x".repeat(100);
    new RelaySession({
      socket, log, timing: { msPerChar: 100, silenceMs: 100000 },
      createEngine: factory([
        { text: ["Bye Mai."], toolCalls: [{ id: "t1", name: "end_call", input: { outcome: "done" } }] },
      ]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "thanks", last: true });
    await vi.advanceTimersByTimeAsync(700); // "Bye Mai." = 8 chars -> 800 ms
    expect(socket.sent.some((m) => m.type === "end")).toBe(false);
    await vi.advanceTimersByTimeAsync(150);
    expect(socket.sent.at(-1)).toMatchObject({ type: "end" });

    const s2 = new FakeSocket();
    new RelaySession({
      socket: s2, log, timing: { msPerChar: 100, silenceMs: 100000 },
      createEngine: factory([{ text: [longBye], toolCalls: [{ id: "t1", name: "end_call", input: { outcome: "done" } }] }]),
    });
    s2.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    s2.frame({ type: "prompt", voicePrompt: "thanks", last: true });
    await vi.advanceTimersByTimeAsync(3990);
    expect(s2.sent.some((m) => m.type === "end")).toBe(false);
    await vi.advanceTimersByTimeAsync(20); // capped at 4000 ms, not 10 s
    expect(s2.sent.at(-1)).toMatchObject({ type: "end" });
  });

  it("sends nothing if the caller hangs up while the goodbye plays", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { msPerChar: 100, silenceMs: 100000 },
      createEngine: factory([{ text: ["Bye Mai."], toolCalls: [{ id: "t1", name: "end_call", input: { outcome: "done" } }] }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "thanks", last: true });
    await vi.advanceTimersByTimeAsync(100);
    socket.close();
    await vi.advanceTimersByTimeAsync(20000);
    expect(socket.sent.some((m) => m.type === "end")).toBe(false);
  });

  it("does not hang up on a caller who speaks during the silence goodbye", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 0, hardEndGraceMs: 500, maxCallMs: 100000 },
      createEngine: factory([{ text: ["Hi?"] }, { text: ["Still there?"] }, { text: ["Good", "bye", "now"], delayMs: 300 }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "hello", last: true });
    await vi.advanceTimersByTimeAsync(5);
    await vi.advanceTimersByTimeAsync(2010); // nudge, then the goodbye turn starts and the backstop is armed
    expect(socket.sent.map((m) => m.token).join("")).toContain("Still there?");
    socket.frame({ type: "interrupt", utteranceUntilInterrupt: "" });
    await vi.advanceTimersByTimeAsync(700); // past the 500 ms backstop
    expect(socket.sent.some((m) => m.type === "end")).toBe(false);
  });

  const goodbyeWithEndCall: FakeStep = { text: ["Bye", " for now."], toolCalls: [{ id: "t9", name: "end_call", input: { outcome: "no response" } }] };

  it("keeps the call when the caller speaks after the silence goodbye finished streaming", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 100, hardEndGraceMs: 20000, maxCallMs: 100000 },
      createEngine: factory([{ text: ["Hi?"] }, { text: ["Still there?"] }, goodbyeWithEndCall, { text: ["Great, go ahead."] }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "hello", last: true });
    await vi.advanceTimersByTimeAsync(5);
    await vi.advanceTimersByTimeAsync(1300); // "Hi?" plays, then silence → nudge
    expect(socket.sent.map((m) => m.token).join("")).toContain("Still there?");
    await vi.advanceTimersByTimeAsync(2200); // nudge plays, then silence → goodbye streams; end waits for playback
    expect(socket.sent.map((m) => m.token).join("")).toContain("Bye for now.");
    expect(socket.sent.some((m) => m.type === "end")).toBe(false);
    socket.frame({ type: "prompt", voicePrompt: "yes I'm here", last: true });
    await vi.advanceTimersByTimeAsync(5);
    expect(socket.sent.map((m) => m.token).join("")).toContain("Great, go ahead.");
    await vi.advanceTimersByTimeAsync(1500); // well past the goodbye's playback delay
    expect(socket.sent.some((m) => m.type === "end")).toBe(false);
  });

  it("keeps the call when the caller talks over a silence goodbye that called end_call", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 0, hardEndGraceMs: 20000, maxCallMs: 100000 },
      createEngine: factory([{ text: ["Hi?"] }, { text: ["Still there?"] }, { ...goodbyeWithEndCall, delayMs: 300 }, { text: ["Sure."] }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "hello", last: true });
    await vi.advanceTimersByTimeAsync(5);
    await vi.advanceTimersByTimeAsync(2010); // nudge, then the goodbye turn starts
    socket.frame({ type: "interrupt", utteranceUntilInterrupt: "Bye" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket.sent.some((m) => m.type === "end")).toBe(false);
    socket.frame({ type: "prompt", voicePrompt: "wait, I'm here", last: true });
    await vi.advanceTimersByTimeAsync(5);
    expect(socket.sent.map((m) => m.token).join("")).toContain("Sure.");
    await vi.advanceTimersByTimeAsync(500);
    expect(socket.sent.some((m) => m.type === "end")).toBe(false);
  });

  it("still ends after an end_call goodbye even if the caller makes a sound during playback", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { msPerChar: 100, silenceMs: 100000 },
      createEngine: factory([{ text: ["Bye Mai."], toolCalls: [{ id: "t1", name: "end_call", input: { outcome: "done" } }] }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "thanks", last: true });
    await vi.advanceTimersByTimeAsync(100);
    socket.frame({ type: "interrupt", utteranceUntilInterrupt: "Bye" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket.sent.at(-1)).toMatchObject({ type: "end" });
  });

  it("wraps up the call when it reaches 40 caller turns", async () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    const steps: FakeStep[] = [...Array.from({ length: 40 }, (_, i) => ({ text: [`r${i}`] })), { text: ["Bye."] }];
    const base = factory(steps);
    new RelaySession({
      socket, log, timing: { silenceMs: 100000, msPerChar: 0, maxCallMs: 10_000_000 },
      createEngine: async (s, sp, re, c) => {
        const e = (await base(s, sp, re, c))!;
        const orig = e.handleUtterance.bind(e);
        e.handleUtterance = (t, o) => { seen.push(t); return orig(t, o); };
        return e;
      },
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    for (let i = 0; i < 39; i++) {
      socket.frame({ type: "prompt", voicePrompt: `u${i}`, last: true });
      await vi.advanceTimersByTimeAsync(5);
    }
    expect(socket.sent.some((m) => m.type === "end")).toBe(false);
    socket.frame({ type: "prompt", voicePrompt: "u39", last: true });
    await vi.advanceTimersByTimeAsync(20);
    expect(seen.at(-2)).toBe("u39");
    expect(seen.at(-1)).toMatch(/turn limit/);
    expect(socket.sent.map((m) => m.token).join("")).toContain("r39");
    expect(socket.sent.at(-1)).toMatchObject({ type: "end" });
    expect(JSON.parse(String(socket.sent.at(-1)?.handoffData))).toEqual({ reason: "turn_limit" });
    expect(engines[0]!.utterances.filter((u) => u.synthetic)).toHaveLength(1);
  });

  it("reports the bound call id on close, and none for a refused session", async () => {
    const onClosed = vi.fn();
    new RelaySession({ socket, log, onClosed, createEngine: factory([{ text: ["x"] }]) });
    socket.frame(setup);
    await flush();
    socket.close();
    expect(onClosed).toHaveBeenCalledWith("caller_hangup", "call_1");

    const s2 = new FakeSocket();
    const onClosed2 = vi.fn();
    new RelaySession({ socket: s2, log, onClosed: onClosed2, createEngine: factory([]) });
    s2.frame({ ...setup, customParameters: { callId: "call_other" } });
    await flush();
    expect(onClosed2).toHaveBeenCalledWith("caller_hangup", null);
  });

  it("closes the socket with 1011 when the engine factory rejects", async () => {
    const closeSpy = vi.spyOn(socket, "close");
    new RelaySession({ socket, log, createEngine: async () => { throw new Error("boom"); } });
    socket.frame(setup);
    await flush();
    expect(closeSpy).toHaveBeenCalledWith(1011);
    expect(log.error).toHaveBeenCalled();
  });

  async function idleSession(extra: FakeStep[]) {
    vi.useFakeTimers();
    const onClosed = vi.fn();
    new RelaySession({
      socket, log, onClosed, timing: { silenceMs: 1000, msPerChar: 0, hardEndGraceMs: 500, maxCallMs: 100000 },
      createEngine: factory([{ text: ["Hi?"] }, ...extra]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "hello", last: true });
    await vi.advanceTimersByTimeAsync(5);
    return onClosed;
  }

  it("re-arms the silence timer after an interrupt while idle", async () => {
    await idleSession([{ text: ["Still there?"] }]);
    await vi.advanceTimersByTimeAsync(600);
    socket.frame({ type: "interrupt", utteranceUntilInterrupt: "" });
    await vi.advanceTimersByTimeAsync(600);
    expect(socket.sent.map((m) => m.token).join("")).not.toContain("Still there?");
    await vi.advanceTimersByTimeAsync(500);
    expect(socket.sent.map((m) => m.token).join("")).toContain("Still there?");
  });

  it("re-arms the silence timer after a blank final prompt", async () => {
    await idleSession([{ text: ["Still there?"] }]);
    socket.frame({ type: "prompt", voicePrompt: "   ", last: true });
    await vi.advanceTimersByTimeAsync(1100);
    expect(socket.sent.map((m) => m.token).join("")).toContain("Still there?");
  });

  it("re-arms the silence timer after a partial prompt that never completes", async () => {
    await idleSession([{ text: ["Still there?"] }]);
    socket.frame({ type: "prompt", voicePrompt: "um", last: false });
    await vi.advanceTimersByTimeAsync(1100);
    expect(socket.sent.map((m) => m.token).join("")).toContain("Still there?");
  });

  describe("unfinalized prompts (partialPrompts on Google calls; Covered live run 2026-12-17)", () => {
    let relay: RelaySession;
    async function partialSession(steps: FakeStep[], timing: Partial<SessionTiming> = {}) {
      vi.useFakeTimers();
      const seen: string[] = [];
      const make = factory(steps);
      relay = new RelaySession({
        socket, log, timing: { silenceMs: 100000, msPerChar: 0, partialSettleMs: 2000, ...timing },
        createEngine: async (s, sp, re, c) => {
          const e = await make(s, sp, re, c);
          const orig = e!.handleUtterance.bind(e);
          e!.handleUtterance = (t: string, o?: { synthetic?: boolean }) => { if (!o?.synthetic) seen.push(t); return orig(t, o); };
          return e;
        },
      });
      socket.frame(setup);
      await vi.advanceTimersByTimeAsync(5);
      return seen;
    }

    it("takes the latest growing partial as the parent's turn once it stops changing", async () => {
      const seen = await partialSession([{ text: ["Ok."] }]);
      socket.frame({ type: "prompt", voicePrompt: "A lô", last: false });
      await vi.advanceTimersByTimeAsync(800);
      socket.frame({ type: "prompt", voicePrompt: "A lô, ai đấy, tôi đang bận", last: false });
      await vi.advanceTimersByTimeAsync(1900);
      expect(seen).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      expect(seen).toEqual(["A lô, ai đấy, tôi đang bận"]);
    });

    it("takes Google's revised partial in place of the earlier one, even when its first word changed (consent calls 2026-12-18)", async () => {
      const seen = await partialSession([{ text: ["Ok."] }]);
      for (const p of ["Dạ", "Dạ là", "Dạ là Lan đây", "A lô là Lan đây ạ", "A lô, là Lan đây ạ. Cậu nói chậm lại giúp tôi"]) {
        socket.frame({ type: "prompt", voicePrompt: p, last: false });
        await vi.advanceTimersByTimeAsync(300);
      }
      await vi.advanceTimersByTimeAsync(2000);
      expect(seen).toEqual(["A lô, là Lan đây ạ. Cậu nói chậm lại giúp tôi"]);
    });

    it("does not answer the same words twice when Twilio's final arrives after the settle", async () => {
      const seen = await partialSession([{ text: ["Ok."] }, { text: ["More."] }]);
      socket.frame({ type: "prompt", voicePrompt: "Dạ tôi nghe", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      socket.frame({ type: "prompt", voicePrompt: "Dạ tôi nghe.", last: true });
      await vi.advanceTimersByTimeAsync(50);
      expect(seen).toEqual(["Dạ tôi nghe"]);
    });

    it("passes on only the new words when the late final says more", async () => {
      const seen = await partialSession([{ text: ["Ok."] }, { text: ["More."] }]);
      socket.frame({ type: "prompt", voicePrompt: "Tôi không tin", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      socket.frame({ type: "prompt", voicePrompt: "Tôi không tin, để tôi gọi con tôi", last: true });
      await vi.advanceTimersByTimeAsync(50);
      expect(seen).toEqual(["Tôi không tin", "để tôi gọi con tôi"]);
    });

    it("drops Twilio's late final for a settled turn even when Google revised a word (never the same answer twice)", async () => {
      const seen = await partialSession([{ text: ["Ok."] }, { text: ["More."] }]);
      socket.frame({ type: "prompt", voicePrompt: "Dạ có ạ", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      socket.frame({ type: "prompt", voicePrompt: "Dạ cố ạ.", last: true });
      await vi.advanceTimersByTimeAsync(50);
      expect(seen).toEqual(["Dạ có ạ"]);
    });

    it("after a settled turn, takes only the new words when Google keeps growing the same unfinalized utterance", async () => {
      const seen = await partialSession([{ text: ["Ok."] }, { text: ["More."] }]);
      socket.frame({ type: "prompt", voicePrompt: "Tôi không tin", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      socket.frame({ type: "prompt", voicePrompt: "Tôi không tin anh là công", last: false });
      socket.frame({ type: "prompt", voicePrompt: "Tôi không tin anh là công an", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      expect(seen).toEqual(["Tôi không tin", "anh là công an"]);
      socket.frame({ type: "prompt", voicePrompt: "Tôi không tin anh là công an", last: true });
      await vi.advanceTimersByTimeAsync(50);
      expect(seen).toEqual(["Tôi không tin", "anh là công an"]);
    });

    const textAfter = (before: number) => socket.sent.slice(before).filter((m) => m.type === "text").map((m) => m.token).join("");

    it("says the rest of its reply again when Twilio's late final for a settled turn cut it off (Covered live run 2026-12-17)", async () => {
      const seen = await partialSession([{ text: ["Bác ơi, tôi gọi từ ngân hàng."] }, { text: ["More."] }]);
      socket.frame({ type: "prompt", voicePrompt: "A lô ai đấy", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      const before = socket.sent.length;
      socket.frame({ type: "interrupt", utteranceUntilInterrupt: "Bác ơi," });
      socket.frame({ type: "prompt", voicePrompt: "A lô ai đấy.", last: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(seen).toEqual(["A lô ai đấy"]);
      expect(textAfter(before).trim()).toBe("tôi gọi từ ngân hàng.");
      // Nobody barged in: the character is not told it was interrupted.
      expect(engines[0]!.interrupts).toEqual([]);
    });

    it("says again only the words after a voice change (the scammer's line, then the coach's), in the voice now playing", async () => {
      await partialSession([{ text: ["Thôi, tôi cúp máy."] }]);
      socket.frame({ type: "prompt", voicePrompt: "Tôi không tin", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      relay.send(JSON.stringify({ type: "config", voice: "coach" }));
      speakers[0]!.say("Đây là cuộc gọi tập.", true);
      const before = socket.sent.length;
      socket.frame({ type: "interrupt", utteranceUntilInterrupt: "Thôi, tôi" });
      socket.frame({ type: "prompt", voicePrompt: "Tôi không tin.", last: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(textAfter(before).trim()).toBe("Đây là cuộc gọi tập.");
    });

    it("a goodbye cut off by the late final is said again before the call ends", async () => {
      const bye = { id: "e1", name: "end_call", input: { outcome: "done" } };
      await partialSession([{ text: ["Bye now, remember the rule."], toolCalls: [bye] }], { msPerChar: 100 });
      socket.frame({ type: "prompt", voicePrompt: "Okay thank you", last: false });
      await vi.advanceTimersByTimeAsync(2000 + 2500);
      const ends = () => socket.sent.filter((m) => m.type === "end").length;
      expect(ends()).toBe(0);
      const before = socket.sent.length;
      socket.frame({ type: "interrupt", utteranceUntilInterrupt: "Bye now," });
      socket.frame({ type: "prompt", voicePrompt: "Okay thank you.", last: true });
      await vi.advanceTimersByTimeAsync(10);
      expect(textAfter(before).trim()).toBe("remember the rule.");
      // The original estimate would have ended at about 2700 ms after the turn: the rest gets its own time to play.
      await vi.advanceTimersByTimeAsync(1000);
      expect(ends()).toBe(0);
      await vi.advanceTimersByTimeAsync(1000);
      expect(ends()).toBe(1);
    });

    it("drops the settled turn's final even when Google rewrote its first words (Covered live run 2026-12-17: \"em bịbị sốt\" came back as \"Dạ em bị sốt\")", async () => {
      const seen = await partialSession([{ text: ["Ok."] }, { text: ["More."] }]);
      socket.frame({ type: "prompt", voicePrompt: "tôi khôngkhông tin", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      socket.frame({ type: "prompt", voicePrompt: "Dạ tôi không tin", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      socket.frame({ type: "prompt", voicePrompt: "Dạ tôi không tin.", last: true });
      await vi.advanceTimersByTimeAsync(50);
      expect(seen).toEqual(["tôi khôngkhông tin"]);
    });

    it("says a word cut in half again from its start", async () => {
      await partialSession([{ text: ["Dạ bác Lan ơi, tôi gọi từ ngân hàng."] }]);
      socket.frame({ type: "prompt", voicePrompt: "A lô ai đấy", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      const before = socket.sent.length;
      socket.frame({ type: "interrupt", utteranceUntilInterrupt: "Dạ bác Lan ơ" });
      socket.frame({ type: "prompt", voicePrompt: "A lô ai đấy.", last: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(textAfter(before).trim()).toBe("ơi, tôi gọi từ ngân hàng.");
    });

    it("still honours a real barge-in after a settled turn", async () => {
      const seen = await partialSession([{ text: ["Bác ơi, tôi gọi từ ngân hàng."] }, { text: ["Ok."] }]);
      socket.frame({ type: "prompt", voicePrompt: "A lô ai đấy", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      socket.frame({ type: "interrupt", utteranceUntilInterrupt: "Bác ơi," });
      socket.frame({ type: "prompt", voicePrompt: "A lô ai đấy. Tôi không có tài khoản nào", last: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(seen).toEqual(["A lô ai đấy", "Tôi không có tài khoản nào"]);
      expect(engines[0]!.interrupts).toEqual(["Bác ơi,"]);
    });

    it("treats a held interrupt with no final as a real barge-in after 400 ms", async () => {
      await partialSession([{ text: ["Bác ơi, tôi gọi từ ngân hàng."] }]);
      socket.frame({ type: "prompt", voicePrompt: "A lô ai đấy", last: false });
      await vi.advanceTimersByTimeAsync(2100);
      socket.frame({ type: "interrupt", utteranceUntilInterrupt: "Bác ơi," });
      await vi.advanceTimersByTimeAsync(300);
      expect(engines[0]!.interrupts).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      expect(engines[0]!.interrupts).toEqual(["Bác ơi,"]);
    });

    it("hears a new answer after a settled turn whose final never came", async () => {
      const seen = await partialSession([{ text: ["Ok."] }, { text: ["More."] }]);
      socket.frame({ type: "prompt", voicePrompt: "A lô, ai đấy, tôi đang bận nấu cơm", last: false });
      await vi.advanceTimersByTimeAsync(12000);
      socket.frame({ type: "prompt", voicePrompt: "Dạ có", last: true });
      await vi.advanceTimersByTimeAsync(50);
      expect(seen).toEqual(["A lô, ai đấy, tôi đang bận nấu cơm", "Dạ có"]);
    });

    it("uses the final, not partial plus final, when the final arrives in time", async () => {
      const seen = await partialSession([{ text: ["Ok."] }]);
      socket.frame({ type: "prompt", voicePrompt: "Who is", last: false });
      await vi.advanceTimersByTimeAsync(500);
      socket.frame({ type: "prompt", voicePrompt: "Who is this", last: true });
      await vi.advanceTimersByTimeAsync(3000);
      expect(seen).toEqual(["Who is this"]);
    });

    it("never settles a turn after the call has ended", async () => {
      const seen = await partialSession([{ text: ["Ok."] }]);
      socket.frame({ type: "prompt", voicePrompt: "Hello", last: false });
      socket.close();
      await vi.advanceTimersByTimeAsync(3000);
      expect(seen).toEqual([]);
    });
  });

  it("aborts a slow turn on interrupt and answers the next prompt", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { silenceMs: 100000, msPerChar: 0 },
      createEngine: factory([{ text: ["a", "b", "c", "d", "e", "f"], delayMs: 100 }, { text: ["Next."] }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "one", last: true });
    await vi.advanceTimersByTimeAsync(250);
    socket.frame({ type: "interrupt", utteranceUntilInterrupt: "ab" });
    await vi.advanceTimersByTimeAsync(10);
    const countAtInterrupt = socket.sent.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket.sent.length).toBe(countAtInterrupt);
    expect(socket.sent.map((m) => m.token).join("")).not.toContain("f");
    socket.frame({ type: "prompt", voicePrompt: "two", last: true });
    await vi.advanceTimersByTimeAsync(300);
    expect(socket.sent.map((m) => m.token).join("")).toContain("Next.");
  });

  it("routes dtmf to the engine as a caller-pressed utterance", async () => {
    let seen = "";
    const llmFactory = factory([{ text: ["ok"] }]);
    new RelaySession({
      socket, log,
      createEngine: async (s, sp, re, c) => {
        const e = await llmFactory(s, sp, re, c);
        const orig = e!.handleUtterance.bind(e);
        e!.handleUtterance = (t: string) => { seen = t; return orig(t); };
        return e;
      },
    });
    socket.frame(setup);
    await flush();
    socket.frame({ type: "dtmf", digit: "1" });
    await flush();
    expect(seen).toBe("[caller pressed 1]");
  });

  it("reports caller_hangup when the socket closes mid-call", async () => {
    const onClosed = vi.fn();
    new RelaySession({ socket, log, onClosed, createEngine: factory([{ text: ["x"] }]) });
    socket.frame(setup);
    await flush();
    socket.close();
    expect(onClosed).toHaveBeenCalledWith("caller_hangup", "call_1");
  });

  it("reports the end_call outcome on close", async () => {
    const onClosed = vi.fn();
    new RelaySession({
      socket, log, onClosed, timing: { msPerChar: 0 },
      createEngine: factory([{ text: ["Bye."], toolCalls: [{ id: "t1", name: "end_call", input: { outcome: "done" } }] }]),
    });
    socket.frame(setup);
    await flush();
    socket.frame({ type: "prompt", voicePrompt: "thanks", last: true });
    await flush();
    socket.close();
    expect(onClosed).toHaveBeenCalledWith("done", "call_1");
  });

  it("fires no timers after the socket closes", async () => {
    await idleSession([{ text: ["Still there?"] }]);
    const before = socket.sent.length;
    socket.close();
    await vi.advanceTimersByTimeAsync(200000);
    expect(socket.sent.length).toBe(before);
  });

  it("ends with time_limit when the time limit hits while a silence backstop is armed", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 0, hardEndGraceMs: 5000, maxCallMs: 2500 },
      createEngine: factory([{ text: ["Hi?"] }, { text: ["Still there?"] }, { text: ["a", "b"], delayMs: 100000 }, { text: [] }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "hello", last: true });
    await vi.advanceTimersByTimeAsync(2100);
    await vi.advanceTimersByTimeAsync(6000);
    expect(JSON.parse(String(socket.sent.at(-1)?.handoffData))).toEqual({ reason: "time_limit" });
  });
  it("send forwards a pre-built message, and nothing once the session is closed", async () => {
    const session = new RelaySession({ socket, log, createEngine: factory([{ text: ["x"] }]) });
    socket.frame(setup);
    await flush();
    session.send(JSON.stringify({ type: "config", language: { code: "vi-VN", ttsProvider: "ElevenLabs", voice: "v" } }));
    expect(socket.sent.at(-1)).toEqual({ type: "config", language: { code: "vi-VN", ttsProvider: "ElevenLabs", voice: "v" } });
    const before = socket.sent.length;
    socket.close();
    session.send(JSON.stringify({ type: "config" }));
    expect(socket.sent.length).toBe(before);
  });

  it("send sends nothing once the session is muted by closeWith", async () => {
    vi.useFakeTimers();
    let control: { closeWith(line: string, reason: string): void } | null = null;
    const session = new RelaySession({
      socket, log,
      createEngine: async (_s, speaker, requestEnd, c) => { control = c; return new ScriptedEngine([], { speaker, requestEnd }); },
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(1);
    control!.closeWith("Goodbye.", "done");
    const before = socket.sent.length;
    session.send(JSON.stringify({ type: "config" }));
    expect(socket.sent.length).toBe(before);
  });

  it("send sends nothing once end has been sent", async () => {
    const session = new RelaySession({
      socket, log, timing: { msPerChar: 0 },
      createEngine: factory([{ text: ["Bye Mai."], toolCalls: [{ id: "t1", name: "end_call", input: { outcome: "done" } }] }]),
    });
    socket.frame(setup);
    await flush();
    socket.frame({ type: "prompt", voicePrompt: "thanks", last: true });
    await vi.waitFor(() => expect(socket.sent.at(-1)).toMatchObject({ type: "end" }));
    const before = socket.sent.length;
    session.send(JSON.stringify({ type: "config" }));
    expect(socket.sent.length).toBe(before);
  });

  it("timingFor sets the timing per call at setup (a longer wrap-up grace for drills)", async () => {
    vi.useFakeTimers();
    new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 0, hardEndGraceMs: 500, maxCallMs: 2000 },
      timingFor: (s) => (s.customParameters?.callId === "call_1" ? { hardEndGraceMs: 3000 } : undefined),
      createEngine: factory([{ text: ["Hi?"] }, { text: ["a", "b", "c", "d", "e", "f", "g", "h"], delayMs: 1000 }]),
    });
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    socket.frame({ type: "prompt", voicePrompt: "hello", last: true });
    await vi.advanceTimersByTimeAsync(5);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(600);
    expect(socket.sent.some((m) => m.type === "end")).toBe(false);
    await vi.advanceTimersByTimeAsync(2500);
    expect(socket.sent.at(-1)).toMatchObject({ type: "end" });
  });

  it("deliverCallerInput runs held caller input as a normal turn", async () => {
    const session = new RelaySession({ socket, log, createEngine: factory([{ text: ["Hello there."] }]) });
    session.deliverCallerInput("ignored before setup");
    socket.frame(setup);
    await flush();
    session.deliverCallerInput("A lô");
    await flush();
    expect(engines[0]?.utterances).toEqual([{ text: "A lô", synthetic: false }]);
    expect(socket.sent.map((m) => m.token).join("")).toBe("Hello there.");
  });

  it("holdInput suspends silence checks while input is held and restarts them from zero on release", async () => {
    vi.useFakeTimers();
    const session = new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 0, hardEndGraceMs: 500 },
      createEngine: factory([{ text: ["Still there?"] }, { text: ["Bye."] }]),
    });
    session.holdInput(true);
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(5);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(socket.sent).toEqual([]);
    expect(engines[0]?.utterances).toEqual([]);
    session.holdInput(false);
    await vi.advanceTimersByTimeAsync(900);
    expect(socket.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(socket.sent.map((m) => m.token).join("")).toBe("Still there?");
  });

  it("starts the silence clock when the welcome greeting ends, even if input is released while it still plays", async () => {
    vi.useFakeTimers();
    const session = new RelaySession({
      socket, log, timing: { silenceMs: 1000, msPerChar: 1000, hardEndGraceMs: 500 }, // greeting "Hi Mai": 6 s
      createEngine: factory([{ text: ["Still there?"] }, { text: ["Bye."] }]),
    });
    session.holdInput(true);
    socket.frame(setup);
    await vi.advanceTimersByTimeAsync(2000); // the verdict comes 2 s into the greeting
    session.holdInput(false);
    await vi.advanceTimersByTimeAsync(4900); // 4 s of greeting left, then 1 s of silence
    expect(socket.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(socket.sent.map((m) => m.token).join("")).toBe("Still there?");
  });
});

