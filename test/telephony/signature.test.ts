import twilio from "twilio";
import { describe, expect, it } from "vitest";
import { isValidTwilioRequest, validateWsUpgrade } from "../../src/telephony/signature.js";

const TOKEN = "test_auth_token_0000000000000000";

describe("Twilio signatures", () => {
  it("accepts a correctly signed webhook and rejects tampering", () => {
    const url = "https://h.example/twiml/inbound";
    const params = { CallSid: "CA1", From: "+15550100001" };
    const sig = twilio.getExpectedTwilioSignature(TOKEN, url, params);
    expect(isValidTwilioRequest(TOKEN, sig, url, params)).toBe(true);
    expect(isValidTwilioRequest(TOKEN, sig, url, { ...params, From: "+12015550199" })).toBe(false);
    expect(isValidTwilioRequest(TOKEN, undefined, url, params)).toBe(false);
  });

  it("accepts a WebSocket upgrade signed with either wss:// or https:// form", () => {
    const wssSig = twilio.getExpectedTwilioSignature(TOKEN, "wss://h.example/relay", {});
    expect(validateWsUpgrade(TOKEN, wssSig, "https://h.example", "/relay")).toEqual({ valid: true, variant: "wss" });
    const httpsSig = twilio.getExpectedTwilioSignature(TOKEN, "https://h.example/relay", {});
    expect(validateWsUpgrade(TOKEN, httpsSig, "https://h.example", "/relay")).toEqual({ valid: true, variant: "https" });
    expect(validateWsUpgrade(TOKEN, "bogus", "https://h.example", "/relay")).toEqual({ valid: false, variant: null });
  });
});
