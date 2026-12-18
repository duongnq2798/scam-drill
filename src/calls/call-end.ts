import type { ConsentResult } from "../characters/consent-engine.js";
import type { Repo } from "../domain/repo.js";
import type { CallRow, Outcome } from "../domain/types.js";
import type { MiniLog } from "../relay/session.js";
import { redact } from "../safety/redact.js";
import type { Scheduler } from "../schedule/scheduler.js";
import type { StopReason } from "../report/build-report.js";
import type { Clock } from "../shared/clock.js";

/** The planners a finished call feeds (the Scheduler). */
export type SchedulerHooks = Pick<Scheduler, "afterConsent" | "afterDrill" | "afterConsentNoAnswer" | "coachCallback">;

export interface CallEndDeps {
  repo: Repo;
  scheduler: SchedulerHooks;
  clock: Pick<Clock, "now">;
  log: MiniLog;
  /** For later tasks (memory, family report, judge page): a drill or judge call was closed with this outcome. Errors are logged. */
  onDrillEnded?: (call: CallRow, outcome: Outcome) => void | Promise<void>;
  /**
   * Task 10's post-drill step (ruling R47: signs, memory, family report), started when a drill or judge call closes through
   * drillEnded, before the follow-ups and never awaited: it cannot block or delay them. Its own filter decides what gets a report.
   * `revealSpoken`: the engine's, or on the restart path whether a coach turn was stored. `fromRestart`: no engine reported the
   * ending (answeredWithoutConversation), so the outcome is only a placeholder `inconclusive`.
   */
  postDrill?: (call: CallRow, outcome: Outcome, o: { revealSpoken: boolean; fromRestart: boolean; stopReason?: StopReason | null }) => void | Promise<void>;
  /**
   * Runs right after any call is closed here, before its follow-ups (Task 12: a judge run ends, so the judge's number is erased).
   * Synchronous; a throw is logged and changes nothing else.
   */
  onClosed?: (call: CallRow, outcome: Outcome) => void;
}

/** Lines of the drill shown to the coach call-back (the most recent ones). */
const WHAT_HAPPENED_LINES = 10;

/**
 * What happens when a call ends (ruling R36). Every path first closes the call with `finishCall`, which never overwrites an
 * outcome: the first verdict wins (a voicemail stays a voicemail when the relay closes later), and the follow-ups run only
 * for that first verdict, so duplicate or late callbacks plan nothing twice.
 *
 * Outcomes stored for calls that are not drills: consent agreed `passed`, declined `stopped`, answered without an answer
 * `inconclusive`; an answered coach call-back `passed` (`stopped` after the stop phrase).
 */
export class CallEnd {
  constructor(private readonly d: CallEndDeps) {}

  /** The call was never answered (no-answer, busy, failed, canceled) or a machine answered. */
  async unanswered(call: CallRow, outcome: "no_answer" | "voicemail"): Promise<void> {
    if (!this.finish(call, outcome)) return;
    await this.safely("unanswered follow-up", async () => {
      if (call.kind === "drill" || call.kind === "judge") await this.d.onDrillEnded?.(call, outcome);
      if (call.enrollmentId === null) return;
      if (call.kind === "consent") this.d.scheduler.afterConsentNoAnswer(call.enrollmentId, call.attempt);
      else if (call.kind === "drill") await this.d.scheduler.afterDrill(call.enrollmentId, outcome);
      // a coach call-back that is not answered is not tried again (spec §4.4)
    });
  }

  /**
   * The consent call ended: the stored answer, or null when nobody answered the question (the second try stays available).
   * `stopRequested`: the person asked to stop being called (not just practising the phrase): declined, and the number opted out.
   */
  async consentEnded(call: CallRow, result: ConsentResult | null, o: { stopRequested?: boolean } = {}): Promise<void> {
    const eid = call.enrollmentId;
    if (eid === null) return;
    if (result === null) {
      if (!this.finish(call, "inconclusive")) return;
      await this.safely("consent retry", async () => void this.d.scheduler.afterConsentNoAnswer(eid, call.attempt));
      return;
    }
    if (!this.finish(call, result.agreed ? "passed" : "stopped")) return;
    await this.safely("consent follow-up", async () => {
      const { repo } = this.d;
      repo.addConsent({ enrollmentId: eid, at: this.d.clock.now().toISOString(), heardTextRedacted: redact(result.heardText), agreed: result.agreed, windows: result.windows });
      const e = repo.enrollmentById(eid);
      if (!e) return;
      if (!result.agreed) {
        if (e.status === "awaiting_consent") repo.setEnrollmentStatus(eid, "declined");
        if (o.stopRequested) {
          repo.optOut(e.phoneHash, this.d.clock.now().toISOString());
          this.d.log.info({ callId: call.id }, "stop requested on the consent call; number opted out");
        }
        return;
      }
      // Stopped or opted out while the call ran (an inbound stop, the family page): a late yes never revives it.
      if (e.status !== "awaiting_consent" || repo.isOptedOut(e.phoneHash)) return;
      if (result.windows.length > 0) repo.setEnrollmentWindows(eid, result.windows);
      repo.setEnrollmentStatus(eid, "active");
      await this.d.scheduler.afterConsent(eid);
    });
  }

  /**
   * A drill (or judge drill) ended with the engine's outcome. Enrollment drills plan the next drill; a hang-up after the pitch
   * before the parent heard the reveal gets the coach call-back, whatever the outcome except `stopped` (rulings R22, R30, R41:
   * a parent who stopped the call, or was upset, is not rung again; the family report asks the child to tell them). Judge drills
   * get no follow-up and no call-back: the judge's page shows the reveal.
   */
  /**
   * `distress`: the act stopped because the parent sounded upset (the engine's stoppedBy). Ruling R66: the enrollment is paused
   * before the report is built, so the report and the family page say so, and nothing more is planned until the family resumes.
   * `refusedEarly`: an `inconclusive` act that ended because the parent told the caller to stop before the pitch, so the
   * report's tip is about the refusal (the engine's refusedBeforePitch).
   */
  async drillEnded(
    call: CallRow, outcome: Outcome, o: { pitchDelivered: boolean; revealSpoken: boolean; fromRestart?: boolean; distress?: boolean; refusedEarly?: boolean },
  ): Promise<void> {
    // Stored on the drill, so the coach call-back praises the refusal instead of "had not decided" (R76 review).
    const refusedEarly = outcome === "inconclusive" && o.refusedEarly === true;
    if (!this.finish(call, outcome, refusedEarly)) return;
    const distress = o.distress === true && outcome === "stopped";
    if (distress && call.kind === "drill" && call.enrollmentId !== null) {
      const id = call.enrollmentId;
      this.safelySync("distress pause", () => {
        if (this.d.repo.pauseEnrollment(id, "distress", this.d.clock.now().toISOString())) this.d.log.info({ callId: call.id }, "the parent sounded upset; practice calls paused");
      });
    }
    const stopReason = outcome === "stopped" ? (distress ? "distress" : "stop_phrase") : refusedEarly ? "refusal" : null;
    this.startPostDrill(call, outcome, { revealSpoken: o.revealSpoken, fromRestart: o.fromRestart === true, stopReason });
    await this.safely("drill follow-up", async () => {
      await this.d.onDrillEnded?.(call, outcome);
      if (call.enrollmentId === null || call.kind !== "drill") return;
      await this.d.scheduler.afterDrill(call.enrollmentId, outcome);
      if (o.pitchDelivered && !o.revealSpoken && outcome !== "stopped") this.d.scheduler.coachCallback(call.id);
    });
  }

  async coachEnded(call: CallRow, stopped: boolean): Promise<void> {
    this.finish(call, stopped ? "stopped" : "passed");
  }

  /**
   * The call is over but no engine reported its ending: the relay never connected, or this process restarted mid-call, or both
   * its relay close and final status were lost (the tick's sweep). What was said is read back from the stored turns: a drill
   * with a scammer line but no coach line had its pitch and not its reveal, so it gets the coach call-back.
   */
  async answeredWithoutConversation(call: CallRow): Promise<void> {
    if (call.kind === "consent") return this.consentEnded(call, null);
    if (call.kind === "coach_callback") {
      this.finish(call, "inconclusive");
      return;
    }
    const turns = this.d.repo.turnsFor(call.id);
    return this.drillEnded(call, "inconclusive", {
      pitchDelivered: turns.some((t) => t.speaker === "scammer"),
      revealSpoken: turns.some((t) => t.speaker === "coach"),
      fromRestart: true,
    });
  }

  /**
   * The person said the stop phrase (or another explicit request to end the practice calls, ruling R60) on a drill or a coach
   * call-back (ruling R21): the enrollment is stopped and the number's hash opted out, so no call of any kind reaches it again.
   * A judge call only ends its act (ruling R61): each judge run is fresh consent by tick, so a judge's number is never opted out.
   */
  stopRequested(call: CallRow): void {
    try {
      const { repo } = this.d;
      if (call.enrollmentId === null) {
        this.d.log.info({ callId: call.id, kind: call.kind }, "stop phrase on a judge call; the act ended, no opt-out");
        return;
      }
      const e = repo.enrollmentById(call.enrollmentId);
      if (!e) return;
      repo.setEnrollmentStatus(e.id, "stopped");
      repo.optOut(e.phoneHash, this.d.clock.now().toISOString());
      this.d.log.info({ callId: call.id, kind: call.kind }, "stop requested on a call; number opted out");
    } catch (err) {
      this.d.log.error({ callId: call.id, err: err instanceof Error ? err.message : "error" }, "stop request could not be stored");
    }
  }

  /** Someone called the drill number and asked to stop: opt the number out and stop its live enrollment. */
  inboundOptOut(phoneHash: string): void {
    try {
      const { repo } = this.d;
      repo.optOut(phoneHash, this.d.clock.now().toISOString());
      const e = repo.activeEnrollmentByPhoneHash(phoneHash);
      if (e) repo.setEnrollmentStatus(e.id, "stopped");
      this.d.log.info({ enrollment: e ? e.id : null }, "inbound caller opted out");
    } catch (err) {
      this.d.log.error({ err: err instanceof Error ? err.message : "error" }, "inbound opt-out could not be stored");
    }
  }

  /** Starts the post-drill step without waiting for it; a throw or a rejection is logged (call id only). */
  private startPostDrill(call: CallRow, outcome: Outcome, x: { revealSpoken: boolean; fromRestart: boolean; stopReason?: StopReason | null }): void {
    const failed = (err: unknown) =>
      this.d.log.error({ callId: call.id, err: err instanceof Error ? err.name : "error" }, "post-drill step failed");
    try {
      const p = this.d.postDrill?.(call, outcome, x);
      if (p) p.catch(failed);
    } catch (err) {
      failed(err);
    }
  }

  /** Closes the call; false (and logged) if it was already closed or the write failed, so no follow-up runs. Never throws. */
  private finish(call: CallRow, outcome: Outcome, refusedEarly = false): boolean {
    try {
      const closed = this.d.repo.finishCall(call.id, { outcome, endedAt: this.d.clock.now().toISOString(), refusedEarly });
      if (closed) {
        this.d.log.info({ callId: call.id, kind: call.kind, outcome }, "call closed");
        this.closedHook(call, outcome);
      }
      return closed;
    } catch (err) {
      this.d.log.error({ callId: call.id, err: err instanceof Error ? err.message : "error" }, "call could not be closed");
      return false;
    }
  }

  private closedHook(call: CallRow, outcome: Outcome): void {
    try {
      this.d.onClosed?.(call, outcome);
    } catch (err) {
      this.d.log.error({ callId: call.id, err: err instanceof Error ? err.name : "error" }, "call-closed hook failed");
    }
  }

  private safelySync(what: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.d.log.error({ err: err instanceof Error ? err.message : "error" }, `${what} failed`);
    }
  }

  private async safely(what: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      this.d.log.error({ err: err instanceof Error ? err.message : "error" }, `${what} failed`);
    }
  }
}

const OPENING: Partial<Record<Outcome, string>> = {
  passed: "The parent hung up on the practice caller without giving anything away, which is exactly the right thing to do.",
  caught:
    "The practice call reached the point where the caller asked for money, a code or card details, and the call ended before the coach could finish explaining. Describe it neutrally; never say they gave anything away.",
  stopped: "The practice call was stopped, and the call ended before the coach could finish explaining.",
};

/** R76 review: an inconclusive drill that ended on the parent's refusal before the pitch. */
const REFUSED_EARLY_OPENING =
  "The parent told the practice caller to stop or go away before the caller had asked for anything, and the call ended before the coach could explain. That was exactly right.";

/**
 * What the coach call-back is told about the drill it follows: the drill's outcome in a sentence and its last lines, from the
 * stored (already redacted) turns, redacted again. The drill is the enrollment's latest closed drill due before the call-back.
 */
export function whatHappened(repo: Repo, coachCall: CallRow): string {
  const drill = drillBefore(repo, coachCall);
  const opening = drill?.outcome === "inconclusive" && drill.refusedEarly
    ? REFUSED_EARLY_OPENING
    : (drill?.outcome && OPENING[drill.outcome]) ?? "The practice call ended before the parent had decided anything.";
  const label = { parent: "Parent", scammer: "Caller", coach: "Coach", consent: "Assistant" } as const;
  const lines = drill ? repo.turnsFor(drill.id).slice(-WHAT_HAPPENED_LINES).map((t) => `${label[t.speaker]}: ${redact(t.textRedacted)}`) : [];
  return lines.length ? `${opening}\nThe practice call (numbers removed):\n${lines.join("\n")}` : opening;
}

/** The drill a coach call-back follows: the enrollment's latest closed drill due before it. */
export function drillBefore(repo: Repo, coachCall: CallRow): CallRow | null {
  if (coachCall.enrollmentId === null) return null;
  return repo.callsFor(coachCall.enrollmentId).filter((c) => c.kind === "drill" && c.outcome !== null && c.dueAt <= coachCall.dueAt).at(-1) ?? null;
}
