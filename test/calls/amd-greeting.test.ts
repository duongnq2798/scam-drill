import { describe, expect, it, vi } from "vitest";
import { HeldEngine, isShortGreeting } from "../../src/calls/live-calls.js";
import type { RelayEngine } from "../../src/relay/engine.js";

describe("isShortGreeting (a person picking up, not a voicemail greeting; Covered 4c5bf99)", () => {
  it.each(["Hello?", "hello", "Hi.", "Hey, hello?", "Yes?", "Yeah, hello?", "Hi, who's this?", "Hello, is it?",
    "A lô", "Alo", "Alô?", "A lô, ai đấy?", "Dạ alo", "Vâng", "Ai đấy ạ?"])("takes %j as a greeting", (t) => {
    expect(isShortGreeting(t)).toBe(true);
  });
  it.each(["", "Hi, you've reached Minh, leave a message after the tone.", "Hello, you have reached the voicemail of",
    "Please leave a message", "Lan", "Hello hello hello hello hello", "The person you are calling",
    "Thuê bao quý khách vừa gọi hiện không liên lạc được", "Xin chào, bạn đã gọi đến", "A lô, ai gọi đấy, có chuyện gì không?",
    "[caller pressed 1]"])("does not take %j", (t) => {
    expect(isShortGreeting(t)).toBe(false);
  });
});

describe("HeldEngine: a short greeting while AMD listens (Covered live runs 2026-12-15 to 12-17, a noisy line)", () => {
  function held() {
    const inner = { greeting: "", busy: false, handleUtterance: vi.fn(async () => undefined), interrupt: vi.fn(), dispose: vi.fn() } satisfies RelayEngine;
    const deliver = vi.fn(), hold = vi.fn(), greeted = vi.fn();
    const engine = new HeldEngine(inner, { deliver, hold, greeted });
    return { engine, inner, deliver, greeted };
  }

  it("reports a short greeting at once, and keeps it for delivery as the parent's first turn", async () => {
    const h = held();
    await h.engine.handleUtterance("A lô?");
    expect(h.greeted).toHaveBeenCalledTimes(1);
    expect(h.inner.handleUtterance).not.toHaveBeenCalled();
    h.engine.release();
    expect(h.deliver).toHaveBeenCalledWith("A lô?");
  });

  it("does not report a voicemail greeting, a longer reply, or a session prompt", async () => {
    const h = held();
    await h.engine.handleUtterance("Hi, you've reached Lan, please leave a message.");
    await h.engine.handleUtterance("Hello, is this about my account?");
    await h.engine.handleUtterance("Hello?", { synthetic: true });
    expect(h.greeted).not.toHaveBeenCalled();
  });
});
