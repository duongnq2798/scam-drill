import type { Repo } from "../domain/repo.js";
import type { CallRow } from "../domain/types.js";
import type { MiniLog } from "../relay/session.js";
import type { PlaceOutcome } from "../schedule/scheduler.js";
import { isQuietHour } from "../schedule/windows.js";
import type { Clock } from "../shared/clock.js";
import { contextFor, type JudgeTargets } from "./call-context.js";
import type { Dialer } from "./dialer.js";
import type { LiveCalls } from "./live-calls.js";
import type { SpendGuard } from "./spend.js";

export interface PlaceDeps {
  repo: Repo;
  dialer: Dialer;
  spend: SpendGuard;
  live: LiveCalls;
  judges: JudgeTargets;
  hashPhone: (e164: string) => string;
  clock: Pick<Clock, "now">;
  log: MiniLog;
}

export type PlaceCall = (call: CallRow) => Promise<PlaceOutcome>;

/**
 * The Scheduler's `place`: rings the person for a claimed call. Re-checks, at the last moment, what the scheduler checked at claim:
 * the number's opt-out, stored consent (except consent and judge calls; the judge's tick is the judge's consent), the
 * enrollment's state, quiet hours (parent local time; judges chose "now"), then the Twilio budget.
 *
 * - A refusal by policy closes the call `skipped` itself and returns: nothing is retried here. A spend refusal also logs a
 *   warning (ruling R35), with the call id and the reason, never the number. The lifetime budget (`budget`) pauses the enrollment
 *   of a drill or a consent call (reason `budget`, rulings R66, R71), so the family page says no practice call will come
 *   instead of the calls silently ending.
 *   Today's ceiling (`daily`) pauses nothing (ruling R70): the returned reason tells the scheduler, which plans the same call
 *   again on a later day (Scheduler.afterDailyCeiling; one place owns planning).
 * - A technical failure throws (a dial error, a judge call whose number is gone): the scheduler closes it `failed` and, for a
 *   consent or drill call, plans the same attempt again (ruling R32).
 * - It dials at most once per call: `beginDial` is one synchronous statement that only the first caller wins, so a doubled
 *   tick, a retry or a second process never rings twice for one call (Review Focus 5).
 */
export function makePlaceCall(d: PlaceDeps): PlaceCall {
  return async (claimed) => {
    const { repo } = d;
    const call = repo.callById(claimed.id);
    // closed, dialed, or being dialed
    if (!call || call.outcome !== null || call.callSid !== null || call.startedAt !== null) return { placed: false, reason: "already_placed" };
    const skip = (why: string): PlaceOutcome => {
      if (repo.finishCall(call.id, { outcome: "skipped" })) d.log.info({ callId: call.id, kind: call.kind, why }, "call not placed");
      return { placed: false, reason: why };
    };
    const ctx = contextFor(call, { repo, judges: d.judges });
    if (!ctx) {
      if (call.kind === "judge") throw new Error("judge call has no number to ring");
      return skip("no_context");
    }
    const hash = ctx.enrollment ? ctx.enrollment.phoneHash : d.hashPhone(ctx.to);
    if (repo.isOptedOut(hash)) return skip("opted_out");
    const now = d.clock.now();
    const e = ctx.enrollment;
    if (e) {
      if (call.kind === "consent") {
        if (e.status !== "awaiting_consent") return skip("status");
      } else if (e.status !== "active" || !repo.hasAgreedConsent(e.id)) {
        return skip("no_consent");
      }
      if (isQuietHour(now, e.tz)) return skip("quiet_hours");
    }
    const admission = d.spend.admit({ to: ctx.to });
    if (!admission.ok) {
      if (repo.finishCall(call.id, { outcome: "skipped" })) {
        d.log.warn({ callId: call.id, kind: call.kind, reason: admission.reason }, "Twilio spend limit reached; call not placed");
      }
      if (admission.reason === "budget" && (call.kind === "drill" || call.kind === "consent") && e) repo.pauseEnrollment(e.id, "budget", now.toISOString());
      return { placed: false, reason: admission.reason };
    }
    if (!repo.beginDial(call.id, now.toISOString())) return { placed: false, reason: "already_placed" };
    const r = await d.dialer.dial({ callId: call.id, to: ctx.to, kind: call.kind });
    if (!r.ok) throw new Error(`dial failed: ${r.error}`);
    repo.setCallSid(call.id, r.callSid);
    d.live.dialed(call.id, r.callSid, ctx.to);
    return { placed: true };
  };
}
