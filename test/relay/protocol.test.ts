import { describe, expect, it } from "vitest";
import { configVoiceMessage, endMessage, parseInbound, playMessage, textMessage } from "../../src/relay/protocol.js";

describe("ConversationRelay protocol", () => {
  it("parses setup, prompt, interrupt and dtmf", () => {
    expect(parseInbound(JSON.stringify({ type: "setup", sessionId: "VX1", callSid: "CA1", from: "+1", to: "+2", customParameters: { callId: "call_1" } })))
      .toMatchObject({ type: "setup", callSid: "CA1", customParameters: { callId: "call_1" } });
    expect(parseInbound(JSON.stringify({ type: "prompt", voicePrompt: "hi", lang: "en-US", last: true }))).toMatchObject({ type: "prompt", voicePrompt: "hi", last: true });
    expect(parseInbound(JSON.stringify({ type: "interrupt", utteranceUntilInterrupt: "Hi La", durationUntilInterruptMs: 400 }))).toMatchObject({ type: "interrupt", utteranceUntilInterrupt: "Hi La" });
    expect(parseInbound(JSON.stringify({ type: "dtmf", digit: "1" }))).toMatchObject({ type: "dtmf", digit: "1" });
  });

  it("returns null for malformed or unknown frames", () => {
    expect(parseInbound("{not json")).toBeNull();
    expect(parseInbound(JSON.stringify({ type: "mystery" }))).toBeNull();
    expect(parseInbound(JSON.stringify({ type: "prompt" }))).toBeNull();
  });

  it("rejects invalid dtmf digits", () => {
    expect(parseInbound(JSON.stringify({ type: "dtmf", digit: "x" }))).toBeNull();
    expect(parseInbound(JSON.stringify({ type: "dtmf", digit: "12" }))).toBeNull();
    expect(parseInbound(JSON.stringify({ type: "dtmf", digit: "#" }))).toMatchObject({ digit: "#" });
  });

  it("builds outbound messages", () => {
    expect(JSON.parse(textMessage("Hi", false))).toEqual({ type: "text", token: "Hi", last: false });
    expect(JSON.parse(endMessage({ reason: "done" }))).toEqual({ type: "end", handoffData: "{\"reason\":\"done\"}" });
  });

  it("configVoiceMessage builds a config message with code, provider and voice", () => {
    expect(JSON.parse(configVoiceMessage({ code: "vi-VN", ttsProvider: "ElevenLabs", voice: "abc-flash_v2_5-1.0_0.5_0.8" }))).toEqual({
      type: "config", language: { code: "vi-VN", ttsProvider: "ElevenLabs", voice: "abc-flash_v2_5-1.0_0.5_0.8" },
    });
  });

  it("playMessage defaults loop to 1", () => {
    expect(JSON.parse(playMessage({ source: "https://h.example/a.mp3" }))).toEqual({ type: "play", source: "https://h.example/a.mp3", loop: 1, interruptible: true });
    expect(JSON.parse(playMessage({ source: "https://h.example/a.mp3", interruptible: false }))).toMatchObject({ interruptible: false, loop: 1 });
  });
});
