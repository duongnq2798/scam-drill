import type { FastifyRequest } from "fastify";
import twilio from "twilio";
import { describe, expect, it } from "vitest";
import { twilioRequestOk } from "../../src/telephony/verify.js";

const TOKEN = "test_auth_token_0000000000000000";
const cfg = (TELEPHONY: "twilio" | "fake") => ({ TELEPHONY, TWILIO_AUTH_TOKEN: TOKEN, baseUrl: "https://h.example" });
const req = (sig: string | undefined, body: Record<string, string>) => ({ url: "/twiml/x?d=1", headers: { "x-twilio-signature": sig }, body }) as unknown as FastifyRequest;

describe("twilioRequestOk", () => {
  it("checks the signature over base URL, path, query and form when telephony is real", () => {
    const body = { CallSid: "CA1" };
    const sig = twilio.getExpectedTwilioSignature(TOKEN, "https://h.example/twiml/x?d=1", body);
    expect(twilioRequestOk(cfg("twilio"), req(sig, body))).toBe(true);
    expect(twilioRequestOk(cfg("twilio"), req(sig, { CallSid: "CA2" }))).toBe(false);
    expect(twilioRequestOk(cfg("twilio"), req(undefined, body))).toBe(false);
  });
  it("skips the check for fake telephony", () => {
    expect(twilioRequestOk(cfg("fake"), req(undefined, {}))).toBe(true);
  });
});
