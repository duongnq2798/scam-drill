import type { Config } from "../config.js";
import type { Repo } from "../domain/repo.js";
import type { CallRow, Lang, Outcome } from "../domain/types.js";
import type { LlmAdapter } from "../llm/types.js";
import type { ParentMemory } from "../memory/types.js";
import { phoneHash } from "../phone.js";
import type { SetupMessage } from "../relay/protocol.js";
import type { StopReason } from "../report/build-report.js";
import type { MiniLog, SessionTiming } from "../relay/session.js";
import { Scheduler } from "../schedule/scheduler.js";
import type { Clock } from "../shared/clock.js";
import { contextFor, type JudgeTargets } from "./call-context.js";
import { CallEnd, whatHappened, type SchedulerHooks } from "./call-end.js";
import type { Dialer } from "./dialer.js";
import { makeEngineFactory, timingForSetup, type CallEngineFactory } from "./engines.js";
import { LiveCalls } from "./live-calls.js";
import { makePlaceCall, type PlaceCall } from "./place.js";
import { spendGuardFrom, type SpendGuard } from "./spend.js";

export interface CallStackDeps {
  config: Config;
  repo: Repo;
  llm: LlmAdapter;
  dialer: Dialer;
  clock: Pick<Clock, "now">;
  memory: ParentMemory;
  log: MiniLog;
  rng: () => number;
  /** Task 12's judge runs; none by default (a judge call without a number is recorded failed). */
  judges?: JudgeTargets;
  /** HMAC of a number, as enrollments store it. Default: phoneHash keyed by SESSION_SECRET. */
  hashPhone?: (e164: string) => string;
  amdFallbackMs?: number;
  relayCloseGraceMs?: number;
  /** The coach's note about drills before `before` (progressNoteFrom(memory)); none by default. */
  progressNote?: (phoneHash: string, lang: Lang, before: Date) => Promise<string | null>;
  onDrillEnded?: (call: CallRow, outcome: Outcome) => void | Promise<void>;
  /** The post-drill step (PostDrill.run): see CallEndDeps.postDrill. */
  postDrill?: (call: CallRow, outcome: Outcome, o: { revealSpoken: boolean; fromRestart: boolean; stopReason?: StopReason | null }) => void | Promise<void>;
  /** Any call closed through CallEnd (see CallEndDeps.onClosed): Task 12 erases a judge's number when its run ends. */
  onCallClosed?: (call: CallRow, outcome: Outcome) => void;
}

/** Everything the call routes and the relay socket use, wired once. */
export interface CallStack {
  config: Config;
  repo: Repo;
  clock: Pick<Clock, "now">;
  log: MiniLog;
  /** Random picks (the judge call-in's surprise scenario). */
  rng: () => number;
  judges: JudgeTargets;
  /** The HMAC every stored phone hash uses (enrollments, opt-outs, judge runs): one function, so they always match. */
  hashPhone: (e164: string) => string;
  scheduler: Scheduler;
  placeCall: PlaceCall;
  callEnd: CallEnd;
  live: LiveCalls;
  spend: SpendGuard;
  dialer: Dialer;
  createEngine: CallEngineFactory;
  timingFor: (setup: SetupMessage) => Partial<SessionTiming> | undefined;
  whatHappenedFor(coachCall: CallRow): string;
}

/** Wires the scheduler to placeCall, and call endings back to the scheduler's planners. */
export function createCallStack(d: CallStackDeps): CallStack {
  const { config, repo, clock, log } = d;
  const judges = d.judges ?? { targetFor: () => null };
  const hashPhone = d.hashPhone ?? ((e164: string) => phoneHash(config.sessionSecret, e164));
  const spend = spendGuardFrom(config, repo, clock);
  let scheduler: Scheduler | null = null;
  const sched = (): Scheduler => {
    if (!scheduler) throw new Error("scheduler not ready");
    return scheduler;
  };
  const hooks: SchedulerHooks = {
    afterConsent: (id) => sched().afterConsent(id),
    afterDrill: (id, o) => sched().afterDrill(id, o),
    afterConsentNoAnswer: (id, attempt) => sched().afterConsentNoAnswer(id, attempt),
    coachCallback: (callId) => sched().coachCallback(callId),
  };
  const callEnd = new CallEnd({
    repo, scheduler: hooks, clock, log, onDrillEnded: d.onDrillEnded, postDrill: d.postDrill, onClosed: d.onCallClosed,
  });
  const live = new LiveCalls({ repo, dialer: d.dialer, spend, callEnd, clock, log, amdFallbackMs: d.amdFallbackMs, relayCloseGraceMs: d.relayCloseGraceMs });
  const placeCall = makePlaceCall({ repo, dialer: d.dialer, spend, live, judges, hashPhone, clock, log });
  // A dialed call whose relay close and final status were both lost: the bound engine ends it, or the stored turns do.
  const onLostCall = async (call: CallRow): Promise<void> => {
    live.meterLost(call, contextFor(call, { repo, judges })?.to ?? null);
    if (await live.closeLost(call.id)) return;
    const fresh = repo.callById(call.id);
    if (fresh && fresh.outcome === null) await callEnd.answeredWithoutConversation(fresh);
  };
  scheduler = new Scheduler({ repo, memory: d.memory, clock, rng: d.rng, place: placeCall, onLostCall, log });
  const createEngine = makeEngineFactory({ config, repo, llm: d.llm, live, callEnd, spend, judges, hashPhone, clock, log, progressNote: d.progressNote });
  return {
    config, repo, clock, log, rng: d.rng, judges, hashPhone, scheduler, placeCall, callEnd, live, spend, dialer: d.dialer, createEngine,
    timingFor: (setup) => timingForSetup(repo, setup),
    whatHappenedFor: (call) => whatHappened(repo, call),
  };
}
