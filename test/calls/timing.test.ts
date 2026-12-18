import { describe, expect, it } from "vitest";
import { CONSENT_TIMING, DRILL_TIMING, timingForSetup } from "../../src/calls/engines.js";

function repoWith(call: Record<string, unknown>, lang: "en" | "vi") {
  return {
    callById: (id: string) => (id === "c1" ? ({ id: "c1", outcome: null, callSid: "CA1", ...call } as never) : null),
    enrollmentById: (id: string) => (id === "e1" ? ({ id: "e1", lang } as never) : null),
  };
}
const outbound = { type: "setup", sessionId: "VX", callSid: "CA1", customParameters: { callId: "c1" } } as never;

describe("timingForSetup by language", () => {
  it("keeps the English pace for an English enrollment", () => {
    expect(timingForSetup(repoWith({ kind: "drill", enrollmentId: "e1" }, "en"), outbound)).toBe(DRILL_TIMING);
    expect(timingForSetup(repoWith({ kind: "consent", enrollmentId: "e1" }, "en"), outbound)).toBe(CONSENT_TIMING);
  });

  it("waits longer per character for a Vietnamese drill and consent call (rig drill 2026-12-18)", () => {
    expect(timingForSetup(repoWith({ kind: "drill", enrollmentId: "e1" }, "vi"), outbound)).toEqual({ ...DRILL_TIMING, msPerChar: 90 });
    expect(timingForSetup(repoWith({ kind: "consent", enrollmentId: "e1" }, "vi"), outbound)).toEqual({ ...CONSENT_TIMING, msPerChar: 90 });
  });

  it("uses the Vietnamese pace for a judge who picked a Vietnamese scenario on the call-in menu", () => {
    const setup = { type: "setup", sessionId: "VX", callSid: "CA1", direction: "inbound", customParameters: { callId: "c1", kind: "judge_callin" } } as never;
    expect(timingForSetup(repoWith({ kind: "judge", enrollmentId: null, scenarioId: "vn_police" }, "en"), setup)).toEqual({ ...DRILL_TIMING, msPerChar: 90 });
  });
});
