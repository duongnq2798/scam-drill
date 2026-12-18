import type { Repo } from "../domain/repo.js";
import { isDrillOutcome, type CallRow, type Enrollment, type Outcome } from "../domain/types.js";
import type { ParentMemory } from "../memory/types.js";
import { pickNext } from "../scenarios/pick.js";
import type { Clock } from "../shared/clock.js";
import { inAllowedWindow, isQuietHour, nextAllowedSlot, randomTimeInWindows } from "./windows.js";

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** At most one drill per enrollment in this many days. */
export const WEEKLY_CAP_DAYS = 7;
/** Consent call tries (spec: up to 2, on different days). */
export const MAX_CONSENT_TRIES = 2;
/** A voicemail or unanswered drill is retried once. */
export const MAX_DRILL_TRIES = 2;
export const COACH_CALLBACK_DELAY_MINUTES = 2;
const TICK_BATCH = 10;

/** A placement that throws is retried this many times per attempt, this long after each failure. */
export const MAX_PLACE_FAILURES = 3;
export const FAILURE_BACKOFF_MINUTES = 15;
/** A call claimed this long ago that was never dialed and never closed died with its process: closed `failed` and re-planned. */
export const STALE_CLAIM_MINUTES = 15;

/**
 * A dialed call still open this long after it was dialed (Twilio's 600 s time limit plus a 5-minute margin) has lost both its
 * relay close and its final status callback: the tick closes it through `onLostCall`.
 */
export const LOST_CALL_MINUTES = 15;

/** The reason `place` gives when today's spend ceiling refused the call (SpendGuard's `daily`). */
export const DAILY_CEILING = "daily";

/** What `place` may report: placed (a Twilio call exists) or not, and why. Returning nothing counts as placed. */
export type PlaceOutcome = { placed: true } | { placed: false; reason: string };

export type DrillNowResult =
  | { ok: true; callId: string; status: "dialing" }
  | { ok: false; reason: "not_found" | "no_consent" | "outside_window" | "busy" }
  | { ok: false; reason: "skipped"; detail: string; callId: string }
  | { ok: false; reason: "failed"; callId: string };

export type SchedulerOptions = {
  repo: Repo;
  memory: ParentMemory;
  clock: Pick<Clock, "now">;
  rng: () => number;
  /** Task 9: places the call through Twilio. May throw; the tick records the failure and carries on. */
  place: (call: CallRow) => Promise<PlaceOutcome | void>;
  /** Task 9: closes a dialed call whose callbacks were all lost (see LOST_CALL_MINUTES). Optional; errors are swallowed. */
  onLostCall?: (call: CallRow) => Promise<void>;
  /** Optional: only `error` is used (placement gave up). A pino logger fits. */
  log?: { error(o: object, m?: string): void };
};

export class Scheduler {
  constructor(private readonly o: SchedulerOptions) {}

  /**
   * Claims every due call and hands each to `place`. Returns how many were handed over and placed without throwing.
   * A claimed call that must not be placed (opted out, enrollment in the wrong state, weekly cap, claimed in quiet hours or outside the
   * parent's windows) is closed `skipped`. A drill or consent call skipped for the cap or the clock is re-planned (same attempt); a late
   * coach call-back is just dropped. A throwing `place` closes the call `failed` and re-plans the same attempt (see recordFailedPlacement).
   * A call `place` refused for today's spend ceiling is planned again on a later day (afterDailyCeiling, ruling R70).
   */
  async tick(): Promise<number> {
    const now = this.o.clock.now();
    await this.recoverStaleClaims(now);
    await this.closeLostCalls(now);
    const due = this.o.repo.claimDueCalls(now, TICK_BATCH);
    let placed = 0;
    for (const call of due) {
      try {
        if (!this.mayPlace(call, now)) continue;
        const r = await this.o.place(call);
        if (r && !r.placed && r.reason === DAILY_CEILING) this.afterDailyCeiling(call);
        placed++;
      } catch {
        await this.recordFailedPlacement(call);
      }
    }
    return placed;
  }

  /** Consent given: the first drill, 2 to 7 days later inside a window. Returns the call id, or null if none could be planned. */
  async afterConsent(enrollmentId: string): Promise<string | null> {
    const e = this.activeEnrollment(enrollmentId);
    return e ? this.planFresh(e, 2, 7) : null;
  }

  /** Ruling R66: the family resumed paused practice calls; the next drill is planned like a first one (2 to 7 days, weekly cap kept). */
  async afterResume(enrollmentId: string): Promise<string | null> {
    const e = this.activeEnrollment(enrollmentId);
    return e ? this.planFresh(e, 2, 7) : null;
  }

  /**
   * After a drill ended. `voicemail` and `no_answer` get one retry 1 to 3 days later (same scenario), then the next cycle;
   * every other outcome except `stopped` plans the next drill 7 to 10 days later. Returns the new call id or null.
   */
  async afterDrill(enrollmentId: string, outcome: Outcome): Promise<string | null> {
    const e = this.activeEnrollment(enrollmentId);
    if (!e || outcome === "stopped") return null;
    const last = this.latestClaimedDrill(enrollmentId);
    if ((outcome === "voicemail" || outcome === "no_answer") && last && last.attempt < MAX_DRILL_TRIES) {
      return this.planDrill(e, { minDays: 1, maxDays: 3, attempt: last.attempt + 1, scenarioId: last.scenarioId, variant: last.variant, exceptId: last.id });
    }
    return this.planFresh(e, WEEKLY_CAP_DAYS, WEEKLY_CAP_DAYS + 3);
  }

  /**
   * The consent call number `attempt` rang and got no answer: try once more the next day. After the second try mark the enrollment
   * `unreachable`, but only if that attempt really had a Twilio call (a callSid); otherwise nothing changes.
   */
  afterConsentNoAnswer(enrollmentId: string, attempt: number): string | null {
    const { repo } = this.o;
    const e = repo.enrollmentById(enrollmentId);
    if (!e || e.status !== "awaiting_consent") return null;
    if (attempt >= MAX_CONSENT_TRIES) {
      const rang = repo.callsFor(enrollmentId).some((c) => c.kind === "consent" && c.attempt === attempt && c.callSid !== null);
      if (rang) repo.setEnrollmentStatus(enrollmentId, "unreachable");
      return null;
    }
    return repo.tx(() => {
      if (repo.callsFor(enrollmentId).some((c) => c.kind === "consent" && c.claimedAt === null)) return null;
      const at = randomTimeInWindows({ from: this.o.clock.now(), minDays: 1, maxDays: 2, windows: e.windows, tz: e.tz, rng: this.o.rng });
      return repo.scheduleCall({ enrollmentId, kind: "consent", dueAt: at.toISOString(), attempt: attempt + 1 });
    });
  }

  /**
   * Ruling R70: `place` refused this call for today's spend ceiling (it is closed `skipped`; nothing is paused). The same call is
   * planned again on a later day, the next day or after, inside the parent's windows: a drill keeps its scenario, variant and
   * attempt, and the weekly cap and quiet hours still hold (planDrill); a consent call keeps its attempt, so the enrollment is not
   * left waiting with nothing planned. Judge calls and coach call-backs are not tried again. Returns the new call id, or null.
   */
  afterDailyCeiling(call: CallRow): string | null {
    const { repo } = this.o;
    if (call.enrollmentId === null) return null;
    if (call.kind === "drill") {
      const e = this.activeEnrollment(call.enrollmentId);
      return e ? this.planDrill(e, { minDays: 1, maxDays: 2, attempt: call.attempt, scenarioId: call.scenarioId, variant: call.variant }) : null;
    }
    if (call.kind !== "consent") return null;
    const e = repo.enrollmentById(call.enrollmentId);
    if (!e || e.status !== "awaiting_consent" || repo.isOptedOut(e.phoneHash)) return null;
    return repo.tx(() => {
      if (repo.callsFor(e.id).some((c) => c.kind === "consent" && c.claimedAt === null)) return null;
      const at = randomTimeInWindows({ from: this.o.clock.now(), minDays: 1, maxDays: 2, windows: e.windows, tz: e.tz, rng: this.o.rng });
      return repo.scheduleCall({ enrollmentId: e.id, kind: "consent", dueAt: at.toISOString(), attempt: call.attempt });
    });
  }

  /**
   * Plans the coach call-back 2 minutes from now after a drill hang-up that was not revealed (Task 9 decides when). Skipped (null) in quiet hours,
   * when the enrollment is not active or opted out, or when a call-back for that drill already exists.
   */
  coachCallback(callId: string): string | null {
    const call = this.o.repo.callById(callId);
    if (!call || call.enrollmentId === null) return null;
    const e = this.activeEnrollment(call.enrollmentId);
    if (!e) return null;
    const due = new Date(this.o.clock.now().getTime() + COACH_CALLBACK_DELAY_MINUTES * MINUTE_MS);
    if (isQuietHour(due, e.tz)) return null;
    const existing = this.o.repo.callsFor(e.id).some((c) => c.kind === "coach_callback" && c.dueAt >= call.dueAt);
    if (existing) return null;
    return this.o.repo.scheduleCall({ enrollmentId: e.id, kind: "coach_callback", scenarioId: call.scenarioId, variant: call.variant, dueAt: due.toISOString() });
  }

  /**
   * The owner's "drill now" (spec 7a): a drill for an enrollment with stored consent, placed at once. It skips only the 2-7-day
   * delay and the weekly cap; never consent, opt-out, the parent's windows or quiet hours (and placeCall still checks spend).
   * Refused while another call of the enrollment is in flight. Scheduling and claiming are one transaction, so a tick never
   * sees the call unclaimed; a throwing placement is recorded like a tick's.
   */
  async drillNow(enrollmentId: string): Promise<DrillNowResult> {
    const { repo } = this.o;
    const e = repo.enrollmentById(enrollmentId);
    if (!e) return { ok: false, reason: "not_found" };
    if (e.status !== "active" || repo.isOptedOut(e.phoneHash) || !repo.hasAgreedConsent(e.id)) return { ok: false, reason: "no_consent" };
    const now = this.o.clock.now();
    if (!inAllowedWindow(now, e.windows, e.tz)) return { ok: false, reason: "outside_window" };
    const history = await this.o.memory.recall(e.phoneHash);
    const pick = pickNext({ region: e.region, history, rng: this.o.rng, now });
    const call = repo.tx(() => {
      if (repo.callsFor(e.id).some((c) => c.claimedAt !== null && c.outcome === null)) return null;
      const id = repo.scheduleCall({ enrollmentId: e.id, kind: "drill", scenarioId: pick.scenarioId, variant: pick.variant, dueAt: now.toISOString(), attempt: 1 });
      return id ? repo.claimCall(id, now) : null;
    });
    if (!call) return { ok: false, reason: "busy" };
    let placed: PlaceOutcome | void;
    try {
      placed = await this.o.place(call);
    } catch {
      await this.recordFailedPlacement(call);
      return { ok: false, reason: "failed", callId: call.id };
    }
    if (placed && !placed.placed) {
      if (placed.reason === DAILY_CEILING) this.afterDailyCeiling(call);
      return { ok: false, reason: "skipped", detail: placed.reason, callId: call.id };
    }
    const after = repo.callById(call.id);
    if (!after?.callSid) return { ok: false, reason: "skipped", detail: after?.outcome ?? "not_dialed", callId: call.id };
    return { ok: true, callId: call.id, status: "dialing" };
  }

  // ---- internals ----

  private async closeLostCalls(now: Date): Promise<void> {
    if (!this.o.onLostCall) return;
    let lost: CallRow[];
    try {
      lost = this.o.repo.lostCalls(new Date(now.getTime() - LOST_CALL_MINUTES * MINUTE_MS));
    } catch {
      return;
    }
    for (const call of lost) {
      try {
        await this.o.onLostCall(call);
      } catch {
        // never let bookkeeping stop the tick
      }
    }
  }

  /** Claimed over STALE_CLAIM_MINUTES ago, no CallSid, no outcome: the placement died (a restart). Closed `failed` and re-planned. */
  private async recoverStaleClaims(now: Date): Promise<void> {
    let stale: CallRow[];
    try {
      stale = this.o.repo.staleClaims(new Date(now.getTime() - STALE_CLAIM_MINUTES * MINUTE_MS));
    } catch {
      return;
    }
    for (const call of stale) await this.recordFailedPlacement(call);
  }

  private activeEnrollment(id: string): Enrollment | null {
    const e = this.o.repo.enrollmentById(id);
    if (!e || e.status !== "active" || this.o.repo.isOptedOut(e.phoneHash)) return null;
    return e;
  }

  /** Drills that really happened (or are in flight, outcome still null) for the weekly cap: claimed, not closed as unanswered or skipped. */
  private countedDrills(enrollmentId: string, exceptId?: string): CallRow[] {
    return this.o.repo.callsFor(enrollmentId).filter((c) => c.id !== exceptId && c.kind === "drill" && c.claimedAt !== null && (c.outcome === null || isDrillOutcome(c.outcome)));
  }

  /** The last drill a tick handed to `place`; a drill closed without ringing (skipped by a pause, a stop or a check, or failed) never counts. */
  private latestClaimedDrill(enrollmentId: string): CallRow | null {
    const drills = this.o.repo.callsFor(enrollmentId).filter((c) => c.kind === "drill" && c.claimedAt !== null && c.outcome !== "skipped" && c.outcome !== "failed");
    return drills.at(-1) ?? null;
  }

  /** Picks the scenario from the parent's memory (async), then plans synchronously. */
  private async planFresh(e: Enrollment, minDays: number, maxDays: number): Promise<string | null> {
    const history = await this.o.memory.recall(e.phoneHash);
    const pick = pickNext({ region: e.region, history, rng: this.o.rng, now: this.o.clock.now() });
    return this.planDrill(e, { minDays, maxDays, scenarioId: pick.scenarioId, variant: pick.variant, attempt: 1 });
  }

  /** Synchronous so the pending check and the insert are one step: a doubled planner call never queues two drills. */
  private planDrill(
    e: Enrollment,
    p: { minDays: number; maxDays: number; scenarioId: string | null; variant: string | null; attempt: number; exceptId?: string },
  ): string | null {
    const { repo, rng } = this.o;
    return repo.tx(() => {
      if (repo.callsFor(e.id).some((c) => c.kind === "drill" && c.claimedAt === null)) return null;
      const now = this.o.clock.now().getTime();
      const earliest = Math.max(
        now + p.minDays * DAY_MS,
        ...this.countedDrills(e.id, p.exceptId).map((c) => Date.parse(c.claimedAt as string) + WEEKLY_CAP_DAYS * DAY_MS),
      );
      const at = randomTimeInWindows({
        from: new Date(earliest), minDays: 0, maxDays: Math.max(p.maxDays - p.minDays, 1), windows: e.windows, tz: e.tz, rng,
      });
      return repo.scheduleCall({
        enrollmentId: e.id, kind: "drill", scenarioId: p.scenarioId, variant: p.variant, dueAt: at.toISOString(), attempt: p.attempt,
      });
    });
  }

  private mayPlace(call: CallRow, now: Date): boolean {
    if (call.enrollmentId === null) return true; // judge calls: the judge's own tick is the consent
    const e = this.o.repo.enrollmentById(call.enrollmentId);
    if (!e) return this.skip(call);
    if (this.o.repo.isOptedOut(e.phoneHash)) {
      if (e.status === "awaiting_consent") this.o.repo.setEnrollmentStatus(e.id, "stopped");
      return this.skip(call);
    }
    const statusOk = call.kind === "consent" ? e.status === "awaiting_consent" : e.status === "active";
    if (!statusOk) return this.skip(call);
    if (call.kind === "drill" && this.capBlocks(call, now)) {
      this.skip(call);
      // Same scenario again, after the cap ends.
      this.planDrill(e, { minDays: 0, maxDays: 3, attempt: call.attempt, scenarioId: call.scenarioId, variant: call.variant });
      return false;
    }
    // A coach call-back follows the drill by minutes, so it only has to avoid quiet hours; everything else must also sit in the parent's windows.
    const clockOk = call.kind === "coach_callback" ? !isQuietHour(now, e.tz) : inAllowedWindow(now, e.windows, e.tz);
    if (!clockOk) {
      // Claimed late (a slow tick or a restart): never ring in quiet hours or outside the windows the parent chose.
      this.skip(call);
      if (call.kind === "drill") {
        this.planDrill(e, { minDays: 0, maxDays: 1, attempt: call.attempt, scenarioId: call.scenarioId, variant: call.variant });
      } else if (call.kind === "consent") {
        this.o.repo.scheduleCall({ enrollmentId: e.id, kind: "consent", dueAt: nextAllowedSlot(now, e.windows, e.tz).toISOString(), attempt: call.attempt });
      }
      return false;
    }
    return true;
  }

  private capBlocks(call: CallRow, now: Date): boolean {
    const mine = call.claimedAt as string;
    return this.countedDrills(call.enrollmentId as string).some((c) => {
      if (c.id === call.id) return false;
      const theirs = c.claimedAt as string;
      const earlier = theirs < mine || (theirs === mine && (c.dueAt < call.dueAt || (c.dueAt === call.dueAt && c.id < call.id)));
      return earlier && now.getTime() - Date.parse(theirs) < WEEKLY_CAP_DAYS * DAY_MS;
    });
  }

  private skip(call: CallRow): false {
    this.o.repo.finishCall(call.id, { outcome: "skipped" });
    return false;
  }

  /**
   * A throwing `place` that never got a Twilio call (no sid, no outcome): the call is closed `failed` (never "unanswered") and the SAME attempt
   * is planned again `FAILURE_BACKOFF_MINUTES` later, pushed into the next allowed slot. After MAX_PLACE_FAILURES failures of one attempt it gives up
   * and logs an error; a consent chain leaves the status alone, a drill chain pauses the active enrollment (ruling R66: the family page
   * says so and can resume it, instead of the calls silently ending).
   */
  private async recordFailedPlacement(call: CallRow): Promise<void> {
    try {
      const { repo } = this.o;
      const now = repo.callById(call.id);
      if (!now || now.outcome !== null || now.callSid !== null) return;
      repo.finishCall(call.id, { outcome: "failed" });
      if (call.enrollmentId === null || (call.kind !== "consent" && call.kind !== "drill")) return;
      const e = repo.enrollmentById(call.enrollmentId);
      if (!e) return;
      // Only the current chain counts: failures after the last call of this kind that had any other outcome (or none yet).
      const rows = repo.callsFor(e.id).filter((c) => c.kind === call.kind);
      const lastOther = rows.filter((c) => c.outcome !== "failed" && c.outcome !== "skipped").map((c) => c.dueAt).sort().at(-1) ?? "";
      const failures = rows.filter((c) => c.attempt === call.attempt && c.outcome === "failed" && c.dueAt > lastOther).length;
      if (failures >= MAX_PLACE_FAILURES) {
        this.o.log?.error({ callId: call.id, kind: call.kind, attempt: call.attempt, failures }, "placement failed repeatedly; giving up on this attempt");
        if (call.kind === "drill") repo.pauseEnrollment(e.id, "failures", this.o.clock.now().toISOString());
        return;
      }
      const at = nextAllowedSlot(new Date(this.o.clock.now().getTime() + FAILURE_BACKOFF_MINUTES * MINUTE_MS), e.windows, e.tz);
      if (repo.callsFor(e.id).some((c) => c.kind === call.kind && c.claimedAt === null)) return;
      repo.scheduleCall({
        enrollmentId: e.id, kind: call.kind, scenarioId: call.scenarioId, variant: call.variant, dueAt: at.toISOString(), attempt: call.attempt,
      });
    } catch {
      // never let bookkeeping stop the tick
    }
  }
}
