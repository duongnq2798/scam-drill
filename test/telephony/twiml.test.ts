import { describe, expect, it } from "vitest";
import { buildRelayTwiml, hangupTwiml, sayTwiml, xmlEscape, type RelayVoice } from "../../src/telephony/twiml.js";

const voice = (extra: Partial<RelayVoice> = {}): RelayVoice => ({
  ttsProvider: "ElevenLabs", language: "en-US", speechTimeout: 1000, interruptible: "any", welcomeGreetingInterruptible: "none", dtmfDetection: true, ...extra,
});

describe("TwiML", () => {
  it("escapes XML special characters", () => {
    expect(xmlEscape(`O'Neil & "Sons" <x>`)).toBe("O&apos;Neil &amp; &quot;Sons&quot; &lt;x&gt;");
  });

  it("builds a ConversationRelay connect with parameters and action", () => {
    const xml = buildRelayTwiml({
      wsUrl: "wss://h.example/relay", actionUrl: "https://h.example/relay/ended?callId=call_1&x=1",
      greeting: "Hi Mai, it's the drill", parameters: { callId: "call_1", role: "callout" },
      voice: voice({ welcomeGreetingInterruptible: "any" }),
    });
    expect(xml).toContain('<Connect action="https://h.example/relay/ended?callId=call_1&amp;x=1">');
    expect(xml).toContain('url="wss://h.example/relay"');
    expect(xml).toContain('welcomeGreeting="Hi Mai, it&apos;s the drill"');
    expect(xml).toContain('interruptible="any"');
    expect(xml).toContain('dtmfDetection="true"');
    expect(xml).toContain('<Parameter name="callId" value="call_1"/>');
    expect(xml).not.toContain("voice=");
  });

  it("adds a voice only when configured", () => {
    const xml = buildRelayTwiml({ wsUrl: "wss://h/relay", actionUrl: "https://h/a", greeting: "Hi", parameters: {}, voice: voice({ voice: "abc123" }) });
    expect(xml).toContain('voice="abc123"');
  });

  it("asks for unfinalized prompts only when the voice says so (Google may never finalize a turn)", () => {
    const on = buildRelayTwiml({ wsUrl: "wss://h/relay", actionUrl: "https://h/a", greeting: "Hi", parameters: {}, voice: voice({ partialPrompts: true }) });
    expect(on).toContain('partialPrompts="true"');
    const off = buildRelayTwiml({ wsUrl: "wss://h/relay", actionUrl: "https://h/a", greeting: "Hi", parameters: {}, voice: voice() });
    expect(off).not.toContain("partialPrompts");
  });

  it("builds a hangup response", () => {
    expect(hangupTwiml()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
  });

  it("builds a say-and-hang-up response in the call's language", () => {
    expect(sayTwiml("Sorry <bye>", voice({ language: "vi-VN" }))).toBe('<?xml version="1.0" encoding="UTF-8"?><Response><Say language="vi-VN">Sorry &lt;bye&gt;</Say><Hangup/></Response>');
  });
});
