import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildServer } from "../src/server.js";

describe("loadConfig", () => {
  it("defaults to fake telephony and sqlite memory", () => {
    const c = loadConfig({});
    expect(c.TELEPHONY).toBe("fake");
    expect(c.MEMORY_BACKEND).toBe("sqlite");
    expect(c.SIGNS_BACKEND).toBe("llm");
    expect(c.DB_PATH).toBe("./data/scamdrill.db");
    expect(c.LLM_MODEL).toBe("claude-haiku-5-5");
    expect(c.JUDGE_COUNTRIES).toBe("US,CA");
    expect(c.wsUrl).toBe("ws://localhost:8080/relay");
    expect(c.baseUrl).toBe("http://localhost:8080");
  });

  it("refuses an ACCESS_CODE shorter than 12", () => {
    expect(() => loadConfig({ ACCESS_CODE: "short" })).toThrow(/ACCESS_CODE/);
    expect(loadConfig({ ACCESS_CODE: "a-long-enough-code" }).ACCESS_CODE).toBe("a-long-enough-code");
  });

  it("speech recognition defaults to Google for both languages and can be switched (R34)", () => {
    const c = loadConfig({});
    expect(c.TRANSCRIPTION_PROVIDER_EN).toBe("Google");
    expect(c.TRANSCRIPTION_PROVIDER_VI).toBe("Google");
    expect(loadConfig({ TRANSCRIPTION_PROVIDER_VI: "Deepgram" }).TRANSCRIPTION_PROVIDER_VI).toBe("Deepgram");
    expect(() => loadConfig({ TRANSCRIPTION_PROVIDER_EN: "Whisper" })).toThrow();
  });

  it("TWILIO_BUDGET_USD defaults to 12", () => {
    const c = loadConfig({});
    expect(c.TWILIO_BUDGET_USD).toBe(12);
    expect(c.DAILY_SPEND_CEILING_USD).toBe(3);
  });

  it("twilio telephony without TWILIO_ACCOUNT_SID throws a named error", () => {
    expect(() => loadConfig({ TELEPHONY: "twilio", PUBLIC_BASE_URL: "https://drill.example" })).toThrow(/TWILIO_ACCOUNT_SID/);
  });

  it("R67: real telephony needs a public https PUBLIC_BASE_URL (Twilio must reach it and its signatures are checked against it)", () => {
    const twilio = { TELEPHONY: "twilio", TWILIO_ACCOUNT_SID: "AC0", TWILIO_AUTH_TOKEN: "t", TWILIO_PHONE_NUMBER: "+15005550006" };
    for (const url of [undefined, "http://drill.example", "https://localhost:8443", "https://127.0.0.1", "https://[::1]", "https://app.localhost"]) {
      expect(() => loadConfig({ ...twilio, ...(url ? { PUBLIC_BASE_URL: url } : {}) }), String(url)).toThrow(/PUBLIC_BASE_URL/);
    }
    expect(loadConfig({ ...twilio, PUBLIC_BASE_URL: "https://drill.example/" }).wsUrl).toBe("wss://drill.example/relay");
    // fake telephony keeps the local default
    expect(loadConfig({}).baseUrl).toBe("http://localhost:8080");
  });
});

describe("buildServer", () => {
  it("answers /healthz with {ok:true}", async () => {
    const app = buildServer({ config: loadConfig({}) });
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    await app.close();
  });
});
