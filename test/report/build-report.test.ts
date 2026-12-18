import { describe, expect, it } from "vitest";
import { buildReport } from "../../src/report/build-report.js";
import { scenarios, type ScenarioId } from "../../src/scenarios/catalog.js";
import { DRILL_OUTCOMES } from "../../src/domain/types.js";

const scenario = (id: ScenarioId) => scenarios.find((s) => s.id === id)!;

describe("buildReport", () => {
  it("buildReport for caught includes a conversation tip", () => {
    const r = buildReport({
      outcome: "caught", scenario: scenario("vn_bank_otp"), signs: { noticed: [], missed: ["Asked for a one-time code"] }, parentFirstName: "Lan", lang: "vi",
      revealSpoken: true, at: "2026-12-14T03:00:00.000Z",
    });
    expect(r.conversationTip.length).toBeGreaterThan(40);
    expect(r.conversationTip).toContain("Lan");
    expect(r).toMatchObject({
      outcome: "caught", scenarioTitle: scenario("vn_bank_otp").title, noticed: [], missed: ["Asked for a one-time code"], at: "2026-12-14T03:00:00.000Z",
      parentNeedsTelling: false, tellParent: null,
    });
    const passed = buildReport({ outcome: "passed", scenario: scenario("vn_bank_otp"), signs: { noticed: [], missed: [] }, parentFirstName: "Lan", lang: "vi", revealSpoken: true });
    expect(passed.conversationTip).not.toBe(r.conversationTip);
  });

  it("has a tip for every scenario and drill outcome, with no digits", () => {
    for (const s of scenarios) {
      for (const outcome of DRILL_OUTCOMES) {
        const r = buildReport({ outcome, scenario: s, signs: { noticed: [], missed: [] }, parentFirstName: "Ann", lang: s.lang, revealSpoken: true });
        expect(r.conversationTip).toContain("Ann");
        expect(r.conversationTip).not.toMatch(/\d/);
      }
    }
  });

  it("asks the child to tell the parent after a stop the parent never heard explained (ruling R48)", () => {
    const base = { scenario: scenario("us_tax"), signs: { noticed: [], missed: [] }, parentFirstName: "Ann", lang: "en" as const };
    const r = buildReport({ ...base, outcome: "stopped", revealSpoken: false });
    expect(r.parentNeedsTelling).toBe(true);
    expect(r.tellParent).toBe("Please tell Ann this was a practice call you set up.");
    expect(buildReport({ ...base, outcome: "stopped", revealSpoken: true }).parentNeedsTelling).toBe(false);
    expect(buildReport({ ...base, outcome: "passed", revealSpoken: false }).parentNeedsTelling).toBe(false);
  });

  it("keeps only the scenario's own signs, noticed first", () => {
    const r = buildReport({
      outcome: "passed", scenario: scenario("us_tax"), parentFirstName: "Ann", lang: "en", revealSpoken: true,
      signs: { noticed: ["Threatened arrest", "made up"], missed: ["Threatened arrest", "Rushed a decision"] },
    });
    expect(r.noticed).toEqual(["Threatened arrest"]);
    expect(r.missed).toEqual(["Rushed a decision"]);
  });

  it("final fix I7 (R66): a stopped drill's tip says what happens next: paused after distress, never again after the stop phrase", () => {
    const base = { scenario: scenario("us_tax"), signs: { noticed: [], missed: [] }, parentFirstName: "Ann", lang: "en" as const, outcome: "stopped" as const };
    const upset = buildReport({ ...base, revealSpoken: true, stopReason: "distress" }).conversationTip;
    expect(upset).toMatch(/^Ann said they were scared or upset, so the practice call stopped and practice calls are paused\./);
    expect(upset).toMatch(/resume them on this page/);
    const phrase = buildReport({ ...base, revealSpoken: true, stopReason: "stop_phrase" }).conversationTip;
    expect(phrase).toMatch(/^Ann said the stop phrase, so this number will not get practice calls again\./);
    expect(phrase).not.toMatch(/keep practising/);
  });

  it("owner fix: a refusal before the pitch gets the refusal tip, never 'ended before they decided anything'", () => {
    const base = { scenario: scenario("us_tax"), signs: { noticed: [], missed: [] }, parentFirstName: "Ann", lang: "en" as const, revealSpoken: true };
    const tip = buildReport({ ...base, outcome: "inconclusive", stopReason: "refusal" }).conversationTip;
    expect(tip).toMatch(/^Ann told the caller to stop or go away before the caller had asked for anything\./);
    expect(tip).not.toMatch(/decided anything/);
    // the refusal tip is only for an inconclusive call; any other outcome keeps its own tip
    expect(buildReport({ ...base, outcome: "passed", stopReason: "refusal" }).conversationTip).toMatch(/^Ann did not give the caller/);
  });

  it("fix round 1: copy that is true on every path; neutral after a restart; tell the parent when no call-back will come", () => {
    const base = { scenario: scenario("us_tax"), signs: { noticed: [], missed: [] }, parentFirstName: "Ann", lang: "en" as const };
    const passed = buildReport({ ...base, outcome: "passed", revealSpoken: false });
    expect(passed.conversationTip).not.toMatch(/suspicious/i);
    expect(buildReport({ ...base, outcome: "stopped", revealSpoken: true }).conversationTip).toMatch(/^The practice call was stopped\./);
    const restart = buildReport({ ...base, outcome: "inconclusive", revealSpoken: true, fromRestart: true });
    expect(restart.conversationTip).toMatch(/^The practice call ended without a clear result\./);
    expect(restart.conversationTip).not.toMatch(/decided anything/);
    for (const outcome of ["passed", "caught", "inconclusive"] as const) {
      expect(buildReport({ ...base, outcome, revealSpoken: false, parentStopped: true }).parentNeedsTelling).toBe(true);
      expect(buildReport({ ...base, outcome, revealSpoken: true, parentStopped: true }).parentNeedsTelling).toBe(false);
    }
  });
});
