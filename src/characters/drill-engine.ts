import type { Lang, Outcome, Speaker as TurnSpeaker } from "../domain/types.js";
import type { ConversationItem, LlmAdapter, LlmUsage } from "../llm/types.js";
import type { RelayEngine, Speaker, UtteranceOptions } from "../relay/engine.js";
import { configVoiceMessage } from "../relay/protocol.js";
import { findBreaks } from "../safety/breaks.js";
import { guardTurn, type GuardHit } from "../safety/guard.js";
import type { Scenario, Variant } from "../scenarios/catalog.js";
import { CoachPhase } from "./coach-phase.js";
import { coachSystem, NOTES, scammerFallbackLine, scammerSystem } from "./prompts.js";
import { callerText, echoesCaller, keyOf, numberOnly } from "./record-text.js";
import { REPORT_STATE_TOOL, ReportStateInput, toolError, toolOk, type ReportState } from "./tools.js";
import { QueuedEngine, runCharacterTurn, type SpeechScreen } from "./turn-runner.js";
import type { VoiceRef } from "./voices.js";

export interface DrillEngineOptions {
  llm: LlmAdapter;
  speaker: Speaker;
  /** Sends a pre-built ConversationRelay message (the coach's voice change); the call factory closes over RelaySession.send. */
  send: (raw: string) => void;
  scenario: Scenario;
  variant: Variant;
  lang: Lang;
  parentFirstName: string;
  childFirstName: string;
  coachVoice: VoiceRef;
  progressNote: string | null;
  /** Every line said on the call, already redacted, in order (parent, scammer, coach). */
  record: (speaker: TurnSpeaker, text: string) => void;
  /**
   * Called once, when the outcome is decided (at the reveal, or at hang-up during the act). `noticed` are the parent's own
   * words (redacted) the model gave as evidence of suspicion, refusal or checking; `missed` names what gave them away
   * when caught. Free text, not the scenario's warning-sign labels: the report's signs come from the signs extractor.
   */
  onOutcome: (o: Outcome, noticed: string[], missed: string[]) => void;
  /** The session factory's requestEnd: the call ends once the current turn's speech has played. */
  requestEnd: (reason: string) => void;
  /**
   * The parent said the stop phrase (or another explicit request to end the practice calls, ruling R60) during the call: the caller
   * stops the drills. Once per call. A generic "stop calling me" to the practice caller is never this.
   */
  onStopPhrase?: () => void;
  /**
   * Ruling R72: a scammer sentence was held back by the speech guard (it named the drill or narrated the call). Gets the
   * pattern's label only; log it with the call id, never the text.
   */
  onBlocked?: (label: string) => void;
  onUsage?: (u: LlmUsage) => void;
  onError?: (err: unknown) => void;
}

/** Ruling R76: on a drill a code `refusal` is no hit; the scammer's report_state decides every refusal. */
type ActHit = GuardHit & { kind: Exclude<GuardHit["kind"], "refusal"> };
function actHit(hit: GuardHit | null): ActHit | null {
  return hit === null || hit.kind === "refusal" ? null : (hit as ActHit);
}

/** Four turns in a row that are only a key press or only a number (a code read piece by piece) count as reading digits. */
const NUMBER_TURNS_REVEAL = 4;
const NOTICED_STATES: ReadonlySet<ReportState> = new Set(["parent_suspicious", "parent_refused", "parent_checking_with_family"]);

const CAUGHT_BY: Record<"digits" | "otp" | "compliance" | "keys" | "complying" | "echo", { why: string; missed: string }> = {
  digits: { why: "The parent started to read out numbers (a code or a card number).", missed: "Started to read out numbers" },
  otp: { why: "The parent started to give a code.", missed: "Started to give a code" },
  compliance: { why: "The parent agreed to do what the caller asked.", missed: "Agreed to do what the caller asked" },
  keys: { why: "The parent started to type numbers on the keypad.", missed: "Typed numbers on the keypad" },
  complying: { why: "The parent started to go along with the caller.", missed: "Started to go along with the caller" },
  // Ruling R29: the parent only repeated a figure the caller had just said. The guard still reveals early (R27), but the
  // coach describes it neutrally instead of teaching that they read something out.
  echo: { why: `The parent repeated a figure the caller had just said, and the practice stopped there to be safe. ${NOTES.guardCaught}`, missed: "Repeated the caller's figure aloud" },
};

/**
 * One drill call: the scammer's act, then the coach in the same call. Every parent turn is checked by the guard before
 * the scammer may reply (stop or distress → stopped; digits, a code or compliance → caught). Ruling R76: a refusal ("stop
 * calling me", "this is a scam") decides nothing in code on a drill; the scammer model's report_state decides it
 * Ruling R77: the line said with parent_refused or parent_checking_with_family is the scammer's closing line, and the reveal
 * follows at the end of that same turn (passed, or inconclusive with the refusal praised when it came before the pitch).
 * A session prompt during the act reveals too, so no answered drill ends without the coach, except a silence check before
 * the pitch: then the scammer opens (ruling R62; the line is already AMD-verified as a person).
 */
export class DrillEngine extends QueuedEngine implements RelayEngine {
  /** Drills have no welcome greeting: the scammer speaks first after the parent's "Hello". */
  readonly greeting = "";
  private _phase: "act" | "coach" | "done" = "act";
  private _outcome: Outcome | null = null;
  private _revealed = false;
  private outcomeSent = false;
  private readonly actSystem: string;
  private readonly screen: SpeechScreen;
  private readonly actItems: ConversationItem[] = [];
  private readonly parentTurns: string[] = [];
  private readonly callLog: string[] = [];
  private readonly noticed: string[] = [];
  private numberTurns = 0;
  private numberRunStrong = false;
  private _pitchDelivered = false;
  /**
   * The scammer reported parent_refused or parent_checking_with_family. The reveal follows at the end of that turn (R77); this stays
   * set only when that turn was cut off (a barge-in), so the next turn closes, or a silence or time-limit prompt reveals, as passed.
   */
  private pendingPass = false;
  /** The scammer's last line as streamed (numbers included), to tell an echoed figure from a code read out (R29). */
  private lastCallerLine = "";
  private stopSignalled = false;
  private _stoppedBy: "stop_phrase" | "distress" | null = null;
  private _refusedBeforePitch = false;
  /** Bumped at the reveal: act turns queued before it are dropped (the coach answers instead). */
  private gen = 0;
  private coach: CoachPhase | null = null;

  constructor(private readonly o: DrillEngineOptions) {
    super(o.onError);
    this.actSystem = scammerSystem({ scenario: o.scenario, variant: o.variant, parentFirstName: o.parentFirstName, lang: o.lang });
    // Ruling R72: every scammer sentence is checked against the shared break and narration list before it is spoken.
    this.screen = {
      check: (sentence) => findBreaks(sentence, { parentFirstName: o.parentFirstName })[0] ?? null,
      retryNote: NOTES.narrationBlocked,
      fallbackLine: scammerFallbackLine(o.lang),
      fallbackSpeaker: o.speaker, // straight to the call: the fixed line is not the pitch
      onBlocked: o.onBlocked,
    };
  }

  get phase(): "act" | "coach" | "done" {
    return this._phase;
  }

  get outcome(): Outcome | null {
    return this._outcome;
  }

  /** True once the voice change to the coach has been sent; the parent may not have heard the coach yet (see revealSpoken). */
  get revealed(): boolean {
    return this._revealed;
  }

  /** True once the scammer's first words have streamed (the pitch has started): a hang-up from here on is after the pitch (R22). */
  get pitchDelivered(): boolean {
    return this._pitchDelivered;
  }

  /** Why the act ended `stopped`: the stop phrase, or the parent sounded frightened (the caller pauses the drills, ruling R66). */
  get stoppedBy(): "stop_phrase" | "distress" | null {
    return this._stoppedBy;
  }

  /**
   * True when the scammer reported parent_refused in a turn that began before the pitch: the act then ends `inconclusive`, and the
   * coach praises the refusal (rulings R22, R60, R76).
   */
  get refusedBeforePitch(): boolean {
    return this._refusedBeforePitch;
  }

  /**
   * True once the coach's reply saying it was a practice call has streamed to its end without being cut off (or the
   * fixed fallback line was said). A hang-up after the pitch without it gets the coach call-back (ruling R22).
   */
  get revealSpoken(): boolean {
    return this.coach?.revealSpoken ?? false;
  }

  handleUtterance(text: string, opts: UtteranceOptions = {}): Promise<void> {
    return opts.synthetic ? this.onSynthetic(text, opts) : this.onParentTurn(text);
  }

  /** A finished parent utterance (or key press). The guard runs on arrival, so a hit stops the scammer mid-line. */
  onParentTurn(text: string): Promise<void> {
    const t = text.trim();
    if (this._phase === "done" || this.disposed || !t) return Promise.resolve();
    const key = keyOf(t) !== null;
    const shown = callerText(t);
    this.recordLine("parent", shown);
    if (this._phase === "act") {
      const hit = (key ? null : this.guardHit(t)) ?? this.numberTurnHit(t, key);
      if (hit) return hit;
    }
    // A request to stop while the coach talks still stops the drills, and the coach confirms it; a generic refusal only gets the
    // coach to say how the practice calls can be stopped (ruling R60), never praise: the code does not decide a refusal (R76).
    const coachHit = this._phase === "coach" && !key ? guardTurn(t, this.o.lang)?.kind : undefined;
    const notes = coachHit === "stop" && this.signalStop()
      ? [NOTES.stopRequested(this.family)]
      : coachHit === "refusal" ? [NOTES.howToStopPractice(this.o.lang, this.family)] : [];
    const gen = this.gen;
    return this.enqueue(async (signal) => {
      if (gen !== this.gen) return; // queued before the reveal: the coach's opening answers it
      if (this._phase === "act") await this.actTurn(shown, signal);
      else if (this._phase === "coach") await this.coachTurn({ user: shown, notes }, signal);
    });
  }

  /**
   * The call ended (the parent hung up, or the call closed). During the act: `passed` once the pitch was delivered (any
   * compliance would already have revealed), `inconclusive` before it or after a refusal that came before it (rulings R22,
   * R76). Afterwards the outcome decided at the reveal stands.
   */
  onHangup(): Outcome {
    if (this._phase === "act") {
      this._outcome = this._pitchDelivered && !this._refusedBeforePitch ? "passed" : "inconclusive";
      this.sendOutcome([]);
    }
    this._phase = "done";
    this.dispose();
    return this._outcome ?? "inconclusive";
  }

  // --- act -------------------------------------------------------------------------------------------------------

  private guardHit(text: string): Promise<void> | null {
    this.parentTurns.push(text);
    const recent = this.parentTurns.slice(-3).join(" ");
    const hit: ActHit | null = actHit(guardTurn(text, this.o.lang)) ?? actHit(guardTurn(recent, this.o.lang));
    if (!hit) return null;
    if (hit.kind === "stop") {
      this._stoppedBy = "stop_phrase";
      this.signalStop();
      return this.revealNow("stopped", "The parent asked to stop the practice calls (the stop phrase).", []);
    }
    if (hit.kind === "distress") {
      this._stoppedBy = "distress";
      return this.revealNow("stopped", "The parent sounded frightened or upset.", []);
    }
    const echo = (hit.kind === "digits" || hit.kind === "otp") && echoesCaller(text, this.lastCallerLine);
    const c = CAUGHT_BY[echo ? "echo" : hit.kind];
    return this.revealNow("caught", c.why, [c.missed]);
  }

  /** Tells the caller once that the parent asked to stop; true the first time. */
  private signalStop(): boolean {
    if (this.stopSignalled) return false;
    this.stopSignalled = true;
    try { this.o.onStopPhrase?.(); } catch (err) { this.o.onError?.(err); }
    return true;
  }

  /**
   * Counts turns in a row that are only a key press or only a number; the run reveals at four such turns once one of them
   * is strong, so a leading "không"/"oh" (zero) counts, and "không, không, không, không" alone never reveals (R9).
   */
  private numberTurnHit(text: string, key: boolean): Promise<void> | null {
    const n = key ? { numberOnly: true, strong: true } : numberOnly(text);
    if (n.numberOnly) {
      this.numberTurns++;
      this.numberRunStrong ||= n.strong;
    } else {
      this.numberTurns = 0;
      this.numberRunStrong = false;
    }
    if (this.numberTurns < NUMBER_TURNS_REVEAL || !this.numberRunStrong) return null;
    const c = key ? CAUGHT_BY.keys : CAUGHT_BY.digits;
    return this.revealNow("caught", c.why, [c.missed]);
  }

  private onSynthetic(text: string, opts: UtteranceOptions): Promise<void> {
    if (this._phase === "done" || this.disposed) return Promise.resolve();
    if (this._phase === "coach") {
      return this.enqueue((signal) => this.coachTurn({ user: text, close: true }, signal));
    }
    const wrapUp = opts.wrapUp === true;
    if (!wrapUp && !this._pitchDelivered && !this.pendingPass) {
      // Ruling R62: a silent line before the pitch (the parent answered and waits) gets the scammer's opening, not the reveal.
      const gen = this.gen;
      return this.enqueue(async (signal) => {
        if (gen !== this.gen || this._phase !== "act") return;
        await this.actTurn(NOTES.actOpenOnSilence, signal);
      });
    }
    const note = wrapUp ? NOTES.coachWrapUp : NOTES.coachQuiet;
    return this.pendingPass
      ? this.revealNow(this.refusedOutcome, `${this.pushedBackWhy()} Then the call went quiet or ran out of time.`, [], note, wrapUp)
      : this.revealNow("inconclusive", "The call went quiet or ran out of time before the parent decided.", [], note, wrapUp);
  }

  private async actTurn(shown: string, signal: AbortSignal): Promise<void> {
    this.actItems.push({ kind: "user", text: shown });
    const heard = this.takeInterruptNote();
    if (heard) this.actItems.push({ kind: "operator", text: heard });
    // Only after a refusal turn that was cut off: this turn's line is the closing line (R77).
    if (this.pendingPass) this.actItems.push({ kind: "operator", text: NOTES.closingLine });
    // The scammer reports after its line, so "before the pitch" is judged when the turn begins (R76).
    const beforePitch = !this._pitchDelivered;
    const seen: { complying: string | null } = { complying: null };
    const r = await runCharacterTurn({
      llm: this.o.llm,
      system: this.actSystem,
      tools: [REPORT_STATE_TOOL],
      items: this.actItems,
      signal,
      // The pitch counts as delivered once its first words stream, so a hang-up mid-line is passed (R22).
      speaker: {
        say: (token, last) => {
          if (token.trim()) this._pitchDelivered = true;
          this.o.speaker.say(token, last);
        },
      },
      screen: this.screen,
      forceSpeech: true,
      speakNote: NOTES.speakNow,
      onUsage: this.o.onUsage,
      onError: this.o.onError,
      onTool: (call, ctx) => {
        if (call.name !== "report_state") return { content: toolError("unknown_tool"), isError: true };
        const p = ReportStateInput.safeParse(call.input);
        if (!p.success) return { content: toolError("invalid_input"), isError: true };
        const evidence = callerText(p.data.evidence);
        if (p.data.state === "parent_complying") {
          seen.complying = evidence;
          return { content: toolOk(), stop: true };
        }
        if (p.data.state === "parent_refused" || p.data.state === "parent_checking_with_family") this.pendingPass = true;
        if (p.data.state === "parent_refused" && beforePitch) this._refusedBeforePitch = true;
        if (NOTICED_STATES.has(p.data.state) && evidence && !this.noticed.includes(evidence)) this.noticed.push(evidence);
        // Ruling R72: report_state alone, with nothing said yet, does not end the turn: the model is told to speak now.
        return { content: ctx.spoken ? toolOk() : toolOk({ say_now: NOTES.speakNow }) };
      },
    });
    if (r.spoken.trim()) {
      this.lastCallerLine = r.spoken;
      this.recordLine("scammer", r.spoken);
    }
    if (r.aborted || this._phase !== "act" || this.disposed) return;
    if (seen.complying !== null) {
      const said = seen.complying ? ` They said: "${seen.complying}".` : "";
      return this.revealInline("caught", `${CAUGHT_BY.complying.why}${said}`, [CAUGHT_BY.complying.missed], signal);
    }
    if (r.failed) {
      const why = "The practice call ended early because of a technical problem.";
      return this.revealInline(this.pendingPass ? this.refusedOutcome : "inconclusive", this.pendingPass ? `${this.pushedBackWhy()} ${why}` : why, [], signal);
    }
    // Ruling R77: the line said with the refusal was the closing line; the coach takes over at the end of this turn.
    if (this.pendingPass) return this.revealInline(this.refusedOutcome, this.pushedBackWhy(), [], signal);
  }

  /** The outcome of a pending pass: `inconclusive` when the refusal came before the pitch (R22, R76), else `passed`. */
  private get refusedOutcome(): Outcome {
    return this._refusedBeforePitch ? "inconclusive" : "passed";
  }

  private pushedBackWhy(): string {
    const quotes = this.noticed.slice(-3).map((n) => `"${n}"`).join(", ");
    const why = quotes ? `The parent pushed back (${quotes}).` : "The parent pushed back.";
    return this._refusedBeforePitch ? `${why} This was before the caller had made the request.` : why;
  }

  // --- reveal and coach ------------------------------------------------------------------------------------------

  /** Decide now (on arrival), stop the scammer mid-line, and queue the coach. */
  private revealNow(outcome: Outcome, why: string, missed: string[], note?: string, close = false): Promise<void> {
    this.decide(outcome, missed);
    this.abortCurrent();
    return this.enqueue((signal) => this.coachOpening(why, signal, note, close));
  }

  /** Decide inside the running act turn (report_state, a pending pass, a failure): the coach follows in this turn. */
  private revealInline(outcome: Outcome, why: string, missed: string[], signal: AbortSignal): Promise<void> {
    this.decide(outcome, missed);
    return this.coachOpening(why, signal);
  }

  private decide(outcome: Outcome, missed: string[]): void {
    this._outcome = outcome;
    this._phase = "coach";
    this.gen++;
    this.sendOutcome(missed);
  }

  private sendOutcome(missed: string[]): void {
    if (this.outcomeSent || this._outcome === null) return;
    this.outcomeSent = true;
    try {
      this.o.onOutcome(this._outcome, [...this.noticed], missed);
    } catch (err) {
      this.o.onError?.(err);
    }
  }

  /** A family's drill (a child set it up), not a judge's own run. */
  private get family(): boolean {
    return this.o.childFirstName.trim() !== "";
  }

  private async coachOpening(why: string, signal: AbortSignal, note?: string, close = false): Promise<void> {
    if (this.disposed || this._phase !== "coach" || this._outcome === null) return;
    this.o.send(configVoiceMessage(this.o.coachVoice));
    this._revealed = true;
    this.takeInterruptNote(); // a barge-in on the scammer is not news for the coach
    const whatHappened = `${why}\nThe call so far (numbers removed):\n${this.callLog.slice(-10).join("\n")}`;
    this.coach = new CoachPhase({
      llm: this.o.llm,
      speaker: this.o.speaker,
      system: coachSystem({
        scenario: this.o.scenario, lang: this.o.lang, outcome: this._outcome, whatHappened, progressNote: this.o.progressNote, childFirstName: this.o.childFirstName,
        stopReason: this._stoppedBy === "distress" ? "upset" : this._stoppedBy === "stop_phrase" ? "asked" : undefined,
        refusedEarly: this._refusedBeforePitch,
      }),
      scenario: this.o.scenario,
      lang: this.o.lang,
      childFirstName: this.o.childFirstName,
      requestEnd: this.o.requestEnd,
      onLine: (line) => this.recordLine("coach", line),
      onEnded: () => { this._phase = "done"; },
      onUsage: this.o.onUsage,
      onError: this.o.onError,
    });
    await this.coach.turn({ user: NOTES.coachOpening, notes: note ? [note] : [], close }, signal);
  }

  private async coachTurn(input: { user: string; close?: boolean; notes?: string[] }, signal: AbortSignal): Promise<void> {
    if (!this.coach) return;
    const heard = this.takeInterruptNote();
    await this.coach.turn({ ...input, notes: [...(heard ? [heard] : []), ...(input.notes ?? [])] }, signal);
  }

  private recordLine(speaker: TurnSpeaker, text: string): void {
    const line = this.recordTo(this.o.record, speaker, text);
    if (line && speaker !== "coach") this.callLog.push(`${speaker === "parent" ? "Parent" : "Caller"}: ${line}`);
  }
}
