import { CoachCallbackEngine } from "../characters/coach-callback-engine.js";
import { ConsentEngine } from "../characters/consent-engine.js";
import { DrillEngine } from "../characters/drill-engine.js";
import { InboundEngine, inboundLang } from "../characters/inbound-engine.js";
import { voiceFor } from "../characters/voices.js";
import type { Config } from "../config.js";
import type { Repo } from "../domain/repo.js";
import type { CallRow, Lang, Speaker as TurnSpeaker } from "../domain/types.js";
import type { LlmAdapter } from "../llm/types.js";
import type { RelayEngine, Speaker } from "../relay/engine.js";
import type { SetupMessage } from "../relay/protocol.js";
import type { MiniLog, SessionControl, SessionTiming } from "../relay/session.js";
import type { Clock } from "../shared/clock.js";
import { contextFor, type JudgeTargets } from "./call-context.js";
import { CALL_IN_SCENARIOS, callInCall } from "./call-in.js";
import { drillBefore, whatHappened, type CallEnd } from "./call-end.js";
import { HeldEngine, type LiveCalls } from "./live-calls.js";
import type { SpendGuard } from "./spend.js";

/** Twilio's TimeLimit is 600 s: the session asks for its wrap-up a minute earlier, so the coach is never cut off by Twilio. */
const OUTBOUND_MAX_CALL_MS = 540_000;
/** Drill and coach sessions (ruling R20): the coach's goodbye and a wrap-up reply get time to play before `end`. */
export const DRILL_TIMING: Partial<SessionTiming> = { maxEndDelayMs: 20_000, hardEndGraceMs: 45_000, maxCallMs: OUTBOUND_MAX_CALL_MS };
export const CONSENT_TIMING: Partial<SessionTiming> = { maxCallMs: OUTBOUND_MAX_CALL_MS };
/** Ruling R64: a call into the drill number is capped at two minutes (it only explains the service and records a stop). */
export const INBOUND_TIMING: Partial<SessionTiming> = { maxCallMs: 120_000 };

const E164 = /^\+\d{8,15}$/;

/** A call into the drill number. Twilio marks it in the setup, and our inbound TwiML adds `kind=inbound`; either is enough. */
export function isInboundSetup(setup: SetupMessage): boolean {
  return setup.customParameters?.kind === "inbound" || /^inbound/i.test(setup.direction ?? "");
}

/**
 * The language for a call into the drill number (ruling R67): the caller's live enrollment's language when their number has one,
 * else Vietnamese for a +84 number and English otherwise. The number is only hashed, never stored or logged.
 */
export function inboundLangFor(from: string, d: { repo: Pick<Repo, "activeEnrollmentByPhoneHash">; hashPhone: (e164: string) => string }): Lang {
  const e164 = from.trim();
  if (E164.test(e164)) {
    const e = d.repo.activeEnrollmentByPhoneHash(d.hashPhone(e164));
    if (e) return e.lang;
  }
  return inboundLang(e164);
}

export interface EngineArgs {
  setup: SetupMessage;
  speaker: Speaker;
  requestEnd: (reason: string) => void;
  control: SessionControl;
  /** RelaySession.send: pre-built messages (the coach's voice change). */
  send: (raw: string) => void;
  /** RelaySession.deliverCallerInput: caller input held until AMD said a person answered. */
  deliver: (text: string) => void;
  /** RelaySession.holdInput: silence checks pause while input is held. */
  hold: (held: boolean) => void;
  /** Registers what runs when this relay session closes. */
  onClose: (fn: () => Promise<void>) => void;
}

export interface EngineDeps {
  config: Config;
  repo: Repo;
  llm: LlmAdapter;
  live: LiveCalls;
  callEnd: CallEnd;
  spend: SpendGuard;
  judges: JudgeTargets;
  hashPhone: (e164: string) => string;
  clock: Pick<Clock, "now">;
  log: MiniLog;
  /** Task 10: the coach's note about drills before `before`; null when absent. */
  progressNote?: (phoneHash: string, lang: Lang, before: Date) => Promise<string | null>;
}

export type CallEngineFactory = (a: EngineArgs) => Promise<RelayEngine | null>;

/**
 * Builds the engine for a relay session from the call's kind: consent → ConsentEngine; drill and judge → DrillEngine;
 * coach_callback → CoachCallbackEngine; a call into the drill number → InboundEngine, always (never a scammer, whatever
 * parameters the setup carries: Review Focus 2). Outbound engines are wrapped so input waits for the AMD verdict, record
 * every line (already redacted) as the call's turns, and report their ending to CallEnd when the session closes.
 */
export function makeEngineFactory(d: EngineDeps): CallEngineFactory {
  const errorLog = (callId: string | null) => (err: unknown) =>
    d.log.warn({ callId, err: err instanceof Error ? err.message : "error" }, "character engine error");

  return async (a) => {
    // A call into the product number gets the inbound engine, except the judge call-in's drill: an open judge call created for
    // this very Twilio call once the right access code was given (callInCall checks the row and the CallSid).
    const callIn = isInboundSetup(a.setup) ? callInCall(d.repo, a.setup) : null;
    if (isInboundSetup(a.setup) && !callIn) return inbound(a);
    const callId = a.setup.customParameters?.callId;
    if (!callId) return null;
    const call = d.repo.callById(callId);
    // Only a call that is still open, and only the Twilio call that was dialed for it.
    if (!call || call.outcome !== null || (call.callSid !== null && call.callSid !== a.setup.callSid)) return null;
    const ctx = contextFor(call, { repo: d.repo, judges: d.judges });
    if (!ctx) return null;
    const onError = errorLog(callId);
    let seq = d.repo.turnsFor(callId).length;
    const record = (speaker: TurnSpeaker, text: string) => {
      d.repo.addTurn({ callId, seq: seq++, speaker, textRedacted: text, at: d.clock.now().toISOString() });
    };
    const common = { llm: d.llm, speaker: a.speaker, lang: ctx.lang, requestEnd: a.requestEnd, record, onError };

    let engine: RelayEngine;
    let end: () => Promise<void>;
    if (call.kind === "consent") {
      const e = ctx.enrollment;
      if (!e) return null;
      const consent = new ConsentEngine({
        ...common, parentFirstName: ctx.parentFirstName, childFirstName: ctx.childFirstName, relationship: ctx.relationship, windows: e.windows,
        onConsent: () => {}, // read once at hang-up (onHangup), which also covers a stop request without a yes
      });
      engine = consent;
      end = async () => {
        const result = consent.onHangup();
        await d.callEnd.consentEnded(call, result, { stopRequested: consent.stopRequested });
      };
    } else if (call.kind === "coach_callback") {
      if (!ctx.scenario) return null;
      let stopped = false;
      const drillCall = drillBefore(d.repo, call);
      const coach = new CoachCallbackEngine({
        ...common, scenario: ctx.scenario, childFirstName: ctx.childFirstName, whatHappened: whatHappened(d.repo, call),
        outcome: drillCall?.outcome ?? "inconclusive", // as whatHappened says when no drill is found
        refusedEarly: drillCall?.outcome === "inconclusive" && drillCall.refusedEarly, // praise the refusal (R76 review)
        // progress since drills before the one this call-back follows (that drill may already be in memory)
        progressNote: await progressFor(ctx.enrollment?.phoneHash ?? null, ctx.lang, drillCall?.dueAt ?? call.dueAt),
        onStopPhrase: () => {
          stopped = true;
          d.callEnd.stopRequested(call);
        },
      });
      engine = coach;
      end = async () => {
        coach.dispose();
        await d.callEnd.coachEnded(call, stopped);
      };
    } else {
      if (!ctx.scenario) return null;
      const drill = new DrillEngine({
        ...common, send: a.send, scenario: ctx.scenario, variant: ctx.variant, parentFirstName: ctx.parentFirstName, childFirstName: ctx.childFirstName,
        coachVoice: voiceFor("coach", ctx.lang, d.config), progressNote: await progressFor(ctx.enrollment?.phoneHash ?? null, ctx.lang, call.dueAt),
        onOutcome: () => {}, // the outcome is read at hang-up; reports come from the stored turns (Task 10)
        onStopPhrase: () => d.callEnd.stopRequested(call),
        // Ruling R72: the label of the pattern that held a scammer sentence back, never the text.
        onBlocked: (label) => d.log.warn({ callId, label }, "scammer line held back"),
      });
      engine = drill;
      end = async () => {
        const outcome = drill.onHangup();
        await d.callEnd.drillEnded(call, outcome, {
          pitchDelivered: drill.pitchDelivered, revealSpoken: drill.revealSpoken, distress: drill.stoppedBy === "distress",
          refusedEarly: drill.refusedBeforePitch,
        });
      };
    }

    const held = new HeldEngine(engine, { deliver: a.deliver, hold: a.hold, greeted: () => d.live.greeted(callId) });
    // A call-in was never dialed (no AMD): LiveCalls takes it as a person's at once and the input is released.
    if (!d.live.bind(callId, { release: () => held.release(), mute: () => held.mute(), end })) held.release();
    if (callIn) {
      // No status callback carries a call-in's duration: it is metered at our own number's rate when the session closes, once.
      const started = d.clock.now().getTime();
      a.onClose(async () => {
        const durationSec = (d.clock.now().getTime() - started) / 1000;
        if (d.repo.recordEnd(callId, { durationSec, endedAt: d.clock.now().toISOString() })) {
          d.spend.recordCall({ to: d.config.TWILIO_PHONE_NUMBER || "+1", durationSec, answered: false });
        }
        await d.live.relayClosed(callId);
      });
    } else {
      a.onClose(() => d.live.relayClosed(callId));
    }
    return held;
  };

  async function progressFor(phoneHash: string | null, lang: Lang, beforeIso: string): Promise<string | null> {
    if (!phoneHash || !d.progressNote) return null;
    try {
      return await d.progressNote(phoneHash, lang, new Date(beforeIso));
    } catch {
      return null;
    }
  }

  function inbound(a: EngineArgs): RelayEngine {
    const from = (a.setup.from ?? "").trim();
    const started = d.clock.now().getTime();
    const engine = new InboundEngine({
      llm: d.llm, speaker: a.speaker, lang: inboundLangFor(from, d), requestEnd: a.requestEnd, onError: errorLog(null),
      onOptOut: () => {
        if (E164.test(from)) d.callEnd.inboundOptOut(d.hashPhone(from));
      },
    });
    // An inbound leg costs money too: metered at our own number's rate when the session closes (no status callback for it).
    a.onClose(async () => {
      d.spend.recordCall({ to: d.config.TWILIO_PHONE_NUMBER || "+1", durationSec: (d.clock.now().getTime() - started) / 1000, answered: false });
    });
    return engine;
  }
}

/**
 * Google's Vietnamese voices take about 85 ms a character, against about 65 for English (measured on the 2026-12-18 rig
 * recordings: a 224-character pitch played for 19 s). At the English rate the silence check fired while the scammer was still
 * talking, and the coach revealed the drill before the parent's first answer.
 */
export const VI_SPEECH: Partial<SessionTiming> = { msPerChar: 90 };

/** Session timing by call kind and language, read when the setup arrives. */
export function timingForSetup(repo: Pick<Repo, "callById" | "enrollmentById">, setup: SetupMessage): Partial<SessionTiming> | undefined {
  const vi = (call: CallRow, base: Partial<SessionTiming>) => (callLang(repo, call) === "vi" ? { ...base, ...VI_SPEECH } : base);
  if (isInboundSetup(setup)) {
    const judged = callInCall(repo, setup);
    return judged ? vi(judged, DRILL_TIMING) : INBOUND_TIMING;
  }
  const callId = setup.customParameters?.callId;
  const call = callId ? repo.callById(callId) : null;
  if (!call) return undefined;
  return vi(call, call.kind === "consent" ? CONSENT_TIMING : DRILL_TIMING);
}

/** A call's language: its enrollment's, or for a judge's call-in, the menu its scenario came from. */
function callLang(repo: Pick<Repo, "enrollmentById">, call: CallRow): Lang {
  if (call.enrollmentId) return repo.enrollmentById(call.enrollmentId)?.lang ?? "en";
  return call.scenarioId && (CALL_IN_SCENARIOS.vi as readonly string[]).includes(call.scenarioId) ? "vi" : "en";
}
