import { describe, expect, it } from "vitest";
import { pickNext } from "../../src/scenarios/pick.js";
import { scenarios } from "../../src/scenarios/catalog.js";
import type { DrillObservation } from "../../src/memory/types.js";
import type { ScenarioId, Variant } from "../../src/scenarios/catalog.js";
import type { Outcome } from "../../src/domain/types.js";

const NOW = new Date("2026-12-14T10:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const obs = (scenarioId: ScenarioId, variant: Variant, outcome: Outcome, ageDays: number): DrillObservation => ({
  scenarioId,
  variant,
  outcome,
  signsNoticed: [],
  signsMissed: [],
  at: daysAgo(ageDays),
});
/** Deterministic rng: yields the given values in turn. */
const seq = (...v: number[]) => {
  let i = 0;
  return () => v[i++ % v.length] ?? 0;
};

describe("pickNext", () => {
  it("pickNext prefers an unseen scenario", () => {
    const history = [obs("vn_police", "easy", "passed", 20), obs("vn_bank_otp", "easy", "caught", 30)];
    const pick = pickNext({ region: "VN", history, rng: seq(0.99), now: NOW });
    expect(pick).toEqual({ scenarioId: "vn_child_accident", variant: "easy" });
  });

  it("picks at random among unseen scenarios of the region only", () => {
    const seen = new Set<string>();
    for (const r of [0, 0.34, 0.67, 0.99]) seen.add(pickNext({ region: "US", history: [], rng: () => r, now: NOW }).scenarioId);
    expect([...seen].sort()).toEqual(["us_bank_fraud", "us_grandchild_bail", "us_tax"]);
  });

  it("an unanswered call or voicemail does not count as facing a scenario", () => {
    const history = [
      obs("us_tax", "easy", "passed", 40),
      obs("us_bank_fraud", "easy", "passed", 30),
      obs("us_grandchild_bail", "easy", "no_answer", 20),
      obs("us_grandchild_bail", "easy", "voicemail", 10),
    ];
    expect(pickNext({ region: "US", history, rng: seq(0), now: NOW })).toEqual({ scenarioId: "us_grandchild_bail", variant: "easy" });
  });

  it("pickNext gives the hard variant after an easy pass", () => {
    const history = [
      obs("us_tax", "easy", "caught", 40),
      obs("us_bank_fraud", "easy", "passed", 30),
      obs("us_grandchild_bail", "easy", "caught", 20),
    ];
    expect(pickNext({ region: "US", history, rng: seq(0.5), now: NOW })).toEqual({ scenarioId: "us_bank_fraud", variant: "hard" });
  });

  it("does not offer the hard variant again once it has been drilled", () => {
    const history = [
      obs("us_tax", "easy", "passed", 60),
      obs("us_tax", "hard", "passed", 50),
      obs("us_bank_fraud", "easy", "passed", 30),
      obs("us_grandchild_bail", "easy", "stopped", 20),
    ];
    expect(pickNext({ region: "US", history, rng: seq(0), now: NOW })).toEqual({ scenarioId: "us_bank_fraud", variant: "hard" });
  });

  it("pickNext repeats a caught scenario only after 14 days", () => {
    const base = [obs("vn_police", "easy", "stopped", 50), obs("vn_bank_otp", "easy", "inconclusive", 45)];
    // Caught 13 days ago: too soon, so the random-hard fallback applies and must skip it at any rng.
    const tooSoon = [...base, obs("vn_child_accident", "easy", "caught", 13)];
    for (const r of [0, 0.5, 0.99]) {
      const early = pickNext({ region: "VN", history: tooSoon, rng: () => r, now: NOW });
      expect(early.variant, `rng ${r}`).toBe("hard");
      expect(early.scenarioId, `rng ${r}`).not.toBe("vn_child_accident");
    }

    const due = [...base, obs("vn_child_accident", "easy", "caught", 14)];
    expect(pickNext({ region: "VN", history: due, rng: seq(0), now: NOW })).toEqual({ scenarioId: "vn_child_accident", variant: "easy" });
  });

  it("repeats a caught scenario only if its last drill was caught", () => {
    const history = [
      obs("vn_police", "easy", "caught", 60),
      obs("vn_police", "easy", "stopped", 30),
      obs("vn_bank_otp", "easy", "stopped", 25),
      obs("vn_child_accident", "easy", "stopped", 20),
    ];
    const pick = pickNext({ region: "VN", history, rng: seq(0.99), now: NOW });
    expect(pick.variant).toBe("hard");
  });

  it("falls back to a random hard variant", () => {
    const history = [
      obs("us_tax", "hard", "passed", 40),
      obs("us_bank_fraud", "hard", "passed", 30),
      obs("us_grandchild_bail", "hard", "passed", 20),
      obs("us_tax", "easy", "passed", 60),
      obs("us_bank_fraud", "easy", "passed", 61),
      obs("us_grandchild_bail", "easy", "passed", 62),
    ];
    const picks = new Set<string>();
    for (const r of [0, 0.5, 0.99]) {
      const p = pickNext({ region: "US", history, rng: () => r, now: NOW });
      expect(p.variant).toBe("hard");
      picks.add(p.scenarioId);
    }
    // The most recently drilled scenario (us_grandchild_bail, 20 days ago) is skipped.
    expect([...picks].sort()).toEqual(["us_bank_fraud", "us_tax"]);
  });

  it("random hard never repeats the scenario drilled last", () => {
    const history = [
      obs("us_tax", "easy", "passed", 60),
      obs("us_bank_fraud", "easy", "passed", 61),
      obs("us_grandchild_bail", "easy", "passed", 62),
      obs("us_bank_fraud", "hard", "passed", 30),
      obs("us_grandchild_bail", "hard", "passed", 20),
      obs("us_tax", "hard", "passed", 7),
    ];
    for (const r of [0, 0.5, 0.99]) {
      const p = pickNext({ region: "US", history, rng: () => r, now: NOW });
      expect(p.variant, `rng ${r}`).toBe("hard");
      expect(p.scenarioId, `rng ${r}`).not.toBe("us_tax");
    }
  });

  it("random hard falls back to the whole region when every scenario is excluded", () => {
    const history = [
      obs("us_tax", "hard", "caught", 10),
      obs("us_bank_fraud", "hard", "caught", 5),
      obs("us_grandchild_bail", "hard", "passed", 2),
    ];
    const picks = new Set<string>();
    for (const r of [0, 0.5, 0.99]) {
      const p = pickNext({ region: "US", history, rng: () => r, now: NOW });
      expect(p.variant).toBe("hard");
      picks.add(p.scenarioId);
    }
    expect([...picks].sort()).toEqual(["us_bank_fraud", "us_grandchild_bail", "us_tax"]);
  });

  it("ignores history from the other region", () => {
    const history = [obs("us_tax", "easy", "passed", 10), obs("us_bank_fraud", "easy", "passed", 10), obs("us_grandchild_bail", "easy", "passed", 10)];
    const pick = pickNext({ region: "VN", history, rng: seq(0), now: NOW });
    expect(pick.variant).toBe("easy");
    expect(pick.scenarioId.startsWith("vn_")).toBe(true);
  });

  it("survives an rng that returns 1", () => {
    expect(pickNext({ region: "VN", history: [], rng: () => 1, now: NOW }).scenarioId.startsWith("vn_")).toBe(true);
  });
});

describe("pickNext ignores calls that never reached the parent", () => {
  it("skipped and failed observations do not make a scenario seen", () => {
    const scenarioId = scenarios.find((s) => s.region === "US")!.id;
    const history = (["skipped", "failed"] as const).map((outcome) => ({
      scenarioId, variant: "easy" as const, outcome, signsNoticed: [], signsMissed: [], at: "2026-12-01T00:00:00.000Z",
    }));
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) seen.add(pickNext({ region: "US", history, rng: () => i / 50, now: new Date("2026-12-14T00:00:00Z") }).scenarioId);
    expect(seen.has(scenarioId)).toBe(true); // still unseen, so still a candidate
  });
});
