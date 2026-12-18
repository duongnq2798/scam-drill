import { describe, expect, it } from "vitest";
import { SpendGuard, spendGuardFrom } from "../../src/calls/spend.js";
import { openDb } from "../../src/domain/db.js";
import { Repo } from "../../src/domain/repo.js";
import { FakeClock, testConfig } from "./support.js";

const prices = { usPerMinUsd: 0.084, vnPerMinUsd: 0.265, amdUsd: 0.0075 };

function guard(o: { budgetUsd?: number; dailyUsd?: number } = {}) {
  const repo = new Repo(openDb(":memory:"));
  const clock = new FakeClock(new Date("2026-12-14T03:00:00.000Z"));
  return { repo, clock, g: new SpendGuard({ repo, clock, prices, budgetUsd: o.budgetUsd ?? 12, dailyUsd: o.dailyUsd ?? 3 }) };
}

describe("SpendGuard", () => {
  it("a call to +84 is priced at the VN rate", () => {
    const { repo, g } = guard();
    expect(g.pricePerMin("+84901234567")).toBe(0.265);
    expect(g.pricePerMin("+12025550123")).toBe(0.084);
    // per started minute, plus AMD once when answered
    expect(g.recordCall({ to: "+84901234567", durationSec: 61, answered: true })).toBeCloseTo(2 * 0.265 + 0.0075, 6);
    expect(repo.spendForDay("2026-12-14").twilioUsd).toBeCloseTo(0.5375, 6);
    expect(g.recordCall({ to: "+12025550123", durationSec: 0, answered: false })).toBe(0);
  });

  it("admit refuses when the lifetime budget would pass 12 USD", () => {
    const { repo, g } = guard({ dailyUsd: 100 });
    repo.addSpend("2026-11-01", 11.8, 0);
    // one answered VN minute plus AMD: 0.2725 > 0.2 left
    expect(g.admit({ to: "+84901234567" })).toEqual({ ok: false, reason: "budget" });
    // one answered US minute plus AMD: 0.0915 fits
    expect(g.admit({ to: "+12025550123" })).toEqual({ ok: true });
  });

  it("admit refuses past the daily ceiling (today only, UTC day)", () => {
    const { repo, g } = guard({ dailyUsd: 1 });
    repo.addSpend("2026-12-13", 5, 0);
    expect(g.admit({ to: "+84901234567" })).toEqual({ ok: true });
    repo.addSpend("2026-12-14", 0.8, 0);
    expect(g.admit({ to: "+84901234567" })).toEqual({ ok: false, reason: "daily" });
  });

  it("reads its prices and limits from config", () => {
    const repo = new Repo(openDb(":memory:"));
    const g = spendGuardFrom(testConfig({ TWILIO_BUDGET_USD: "1", TWILIO_PRICE_PER_MIN_VN_USD: "0.5" }), repo, new FakeClock(new Date()));
    expect(g.pricePerMin("+84901234567")).toBe(0.5);
    repo.addSpend("2026-01-01", 0.6, 0);
    expect(g.admit({ to: "+84901234567" })).toEqual({ ok: false, reason: "budget" });
  });
});
