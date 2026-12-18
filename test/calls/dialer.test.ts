import { describe, expect, it } from "vitest";
import { TwilioDialer, type CreateCallParams, type TwilioRest } from "../../src/calls/dialer.js";
import { logSpy } from "./support.js";

function rest(o: { fail?: unknown } = {}) {
  const created: CreateCallParams[] = [];
  const updated: { sid: string; status: string }[] = [];
  const r: TwilioRest = {
    async createCall(p) {
      if (o.fail) throw o.fail;
      created.push(p);
      return { sid: "CA123" };
    },
    async updateCall(sid, u) {
      if (o.fail) throw o.fail;
      updated.push({ sid, status: u.status });
    },
  };
  return { r, created, updated };
}

describe("TwilioDialer", () => {
  it("dials with async AMD (DetectMessageEnd), a 25 s ring, a 600 s limit and callbacks keyed by call id", async () => {
    const { r, created } = rest();
    const d = new TwilioDialer({ rest: r, from: "+15005550006", baseUrl: "https://drill.example", log: logSpy() });
    expect(await d.dial({ callId: "c-1", to: "+84901234567", kind: "drill" })).toEqual({ ok: true, callSid: "CA123" });
    expect(created[0]).toMatchObject({
      to: "+84901234567", from: "+15005550006", url: "https://drill.example/twiml/outbound?callId=c-1", method: "POST",
      timeout: 25, timeLimit: 600, machineDetection: "DetectMessageEnd", asyncAmd: "true",
      statusCallback: "https://drill.example/twilio/status?callId=c-1", asyncAmdStatusCallback: "https://drill.example/twilio/amd?callId=c-1",
    });
  });

  it("a failed create returns only Twilio's numeric code; the number never reaches the log", async () => {
    const { r } = rest({ fail: Object.assign(new Error("The 'To' number +84901234567 is not a valid phone number."), { code: 21211 }) });
    const log = logSpy();
    const d = new TwilioDialer({ rest: r, from: "+15005550006", baseUrl: "https://drill.example", log });
    expect(await d.dial({ callId: "c-1", to: "+84901234567", kind: "consent" })).toEqual({ ok: false, error: "twilio_21211" });
    expect(JSON.stringify(log.lines)).not.toContain("901234567");
  });

  it("hangup completes the call; an error is swallowed and logged by code", async () => {
    const ok = rest();
    await new TwilioDialer({ rest: ok.r, from: "+1", baseUrl: "https://h", log: logSpy() }).hangup("CA9");
    expect(ok.updated).toEqual([{ sid: "CA9", status: "completed" }]);
    const bad = rest({ fail: Object.assign(new Error("gone"), { code: 20404 }) });
    const log = logSpy();
    await expect(new TwilioDialer({ rest: bad.r, from: "+1", baseUrl: "https://h", log }).hangup("CA9")).resolves.toBeUndefined();
    expect(log.lines[0]?.o).toEqual({ code: 20404 });
  });
});
