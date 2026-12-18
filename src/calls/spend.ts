import type { Config } from "../config.js";
import type { Repo } from "../domain/repo.js";
import type { Clock } from "../shared/clock.js";

export interface CallPrices {
  usPerMinUsd: number;
  vnPerMinUsd: number;
  /** Answering-machine detection, charged once per answered call. */
  amdUsd: number;
}

export type SpendAdmission = { ok: true } | { ok: false; reason: "budget" | "daily" };

/**
 * The Twilio budget, enforced in code (spec §9: about $12 in total, no top-up). Estimates from config prices, adapted from
 * Covered's spend governor: a call is billed per started minute at the destination's rate (+84 Vietnam, else US), plus AMD
 * once when answered. A new call is admitted only if one answered minute plus AMD still fits under the lifetime budget
 * (`TWILIO_BUDGET_USD`, every day summed) and today's ceiling (`DAILY_SPEND_CEILING_USD`, UTC day). Calls in flight finish.
 */
export class SpendGuard {
  constructor(private readonly o: { repo: Repo; clock: Pick<Clock, "now">; prices: CallPrices; budgetUsd: number; dailyUsd: number }) {}

  pricePerMin(to: string): number {
    return to.trim().startsWith("+84") ? this.o.prices.vnPerMinUsd : this.o.prices.usPerMinUsd;
  }

  admit(o: { to: string }): SpendAdmission {
    const next = this.pricePerMin(o.to) + this.o.prices.amdUsd;
    if (this.o.repo.spendTotal().twilioUsd + next > this.o.budgetUsd) return { ok: false, reason: "budget" };
    if (this.o.repo.spendForDay(this.day()).twilioUsd + next > this.o.dailyUsd) return { ok: false, reason: "daily" };
    return { ok: true };
  }

  /** A finished call: per started minute, plus AMD when answered. Returns the estimate in USD (also stored for today). */
  recordCall(o: { to: string; durationSec: number; answered: boolean }): number {
    const secs = Number.isFinite(o.durationSec) ? Math.max(0, o.durationSec) : 0;
    const usd = Math.ceil(secs / 60) * this.pricePerMin(o.to) + (o.answered ? this.o.prices.amdUsd : 0);
    if (usd > 0) this.o.repo.addSpend(this.day(), usd, 0);
    return usd;
  }

  private day(): string {
    return this.o.clock.now().toISOString().slice(0, 10);
  }
}

export function spendGuardFrom(
  c: Pick<Config, "TWILIO_PRICE_PER_MIN_US_USD" | "TWILIO_PRICE_PER_MIN_VN_USD" | "TWILIO_AMD_PRICE_USD" | "TWILIO_BUDGET_USD" | "DAILY_SPEND_CEILING_USD">,
  repo: Repo,
  clock: Pick<Clock, "now">,
): SpendGuard {
  return new SpendGuard({
    repo, clock,
    prices: { usPerMinUsd: c.TWILIO_PRICE_PER_MIN_US_USD, vnPerMinUsd: c.TWILIO_PRICE_PER_MIN_VN_USD, amdUsd: c.TWILIO_AMD_PRICE_USD },
    budgetUsd: c.TWILIO_BUDGET_USD, dailyUsd: c.DAILY_SPEND_CEILING_USD,
  });
}
