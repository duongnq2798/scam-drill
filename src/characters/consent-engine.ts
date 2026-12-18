import type { Lang, Speaker as TurnSpeaker, Window } from "../domain/types.js";
import type { ConversationItem, LlmAdapter, LlmUsage } from "../llm/types.js";
import type { RelayEngine, Speaker, UtteranceOptions } from "../relay/engine.js";
import { guardTurn, isSoftStop } from "../safety/guard.js";
import { compilePhrases, normalise, occurrences, tokensOf } from "../safety/text.js";
import { consentFallbackLine, consentGreeting, consentSystem, NOTES } from "./prompts.js";
import { callerText, keyOf } from "./record-text.js";
import { END_CALL_TOOL, EndCallInput, RECORD_CONSENT_TOOL, RecordConsentInput, toolError, toolOk } from "./tools.js";
import { QueuedEngine, runCharacterTurn, silentEndGuard } from "./turn-runner.js";

/** What the consent call heard; a later task stores it (repo.addConsent) and plans the first drill. */
export interface ConsentResult {
  agreed: boolean;
  /** The windows the parent confirmed; empty when they did not agree. */
  windows: Window[];
  /** The parent's words, redacted, one turn per line. */
  heardText: string;
}

export interface ConsentEngineOptions {
  llm: LlmAdapter;
  speaker: Speaker;
  lang: Lang;
  parentFirstName: string;
  childFirstName: string;
  relationship: string;
  /** The windows the child chose at sign-up (used when the parent agrees without naming others). */
  windows: Window[];
  record: (speaker: TurnSpeaker, text: string) => void;
  /**
   * Called at most once per call, with an answer: record_consent after the parent spoke, or a hang-up after they asked to
   * stop without ever saying yes. Never for an unanswered call (silence, a dropped call, a wrong person, a failure).
   */
  onConsent: (c: ConsentResult) => void;
  requestEnd: (reason: string) => void;
  onUsage?: (u: LlmUsage) => void;
  onError?: (err: unknown) => void;
}

const YES = compilePhrases(
  [
    "yes", "yeah", "yep", "yup", "sure", "okay", "agree", "i agree", "alright", "all right", "of course", "go ahead", "sounds good", "fine",
    "có", "đồng ý", "vâng", "ừ", "được", "ừm", "chịu",
  ],
  "exact",
).map((c) => c.forms[0]!);
/** A yes word right after one of these is a refusal: "không có thời gian", "không được đâu", "tôi không có đồng ý", "not okay". */
const YES_NEGATORS = new Set(["không", "chẳng", "chả", "chưa", "đâu", "not", "never"]);

/**
 * A code-level backstop for "no yes, no drills": the model's agreed=true counts only if the parent said something
 * yes-like (not negated in the two words before it) or pressed 1 at some point in the call. The model judges the answer.
 */
export function soundsLikeYes(text: string): boolean {
  if (keyOf(text) === "1") return true;
  const toks = tokensOf(normalise(text));
  return YES.some((y) => occurrences(toks, y).some((i) => !toks.slice(Math.max(0, i - 2), i).some((w) => YES_NEGATORS.has(w))));
}

/**
 * The consent call: says it is an automated assistant in its first sentence (the welcome greeting), never pretends,
 * explains the drill, asks for a spoken yes or key 1, confirms the windows, teaches the stop phrase, and ends with
 * record_consent. No yes, agreed=false.
 */
export class ConsentEngine extends QueuedEngine implements RelayEngine {
  readonly greeting: string;
  private readonly system: string;
  private readonly items: ConversationItem[] = [];
  private readonly heard: string[] = [];
  private yes = false;
  private askedToStop = false;
  /** record_consent ran, or the call was ended without an answer (wrong person, technical problem). */
  private settled = false;
  private result: ConsentResult | null = null;

  constructor(private readonly o: ConsentEngineOptions) {
    super(o.onError);
    this.greeting = consentGreeting({ lang: o.lang, parentFirstName: o.parentFirstName, childFirstName: o.childFirstName, relationship: o.relationship });
    this.system = consentSystem({ lang: o.lang, parentFirstName: o.parentFirstName, childFirstName: o.childFirstName, relationship: o.relationship, windows: o.windows });
    this.recordLine("consent", this.greeting);
  }

  /** The person asked to stop before saying yes (after a yes it is only practice, ruling R67): the caller also opts the number out. */
  get stopRequested(): boolean {
    return this.askedToStop;
  }

  /** The stored answer, once there is one. */
  get consent(): ConsentResult | null {
    return this.result;
  }

  handleUtterance(text: string, opts: UtteranceOptions = {}): Promise<void> {
    const t = text.trim();
    if (this.disposed || this.settled || !t) return Promise.resolve();
    const synthetic = opts.synthetic === true;
    const shown = synthetic ? t : callerText(t, { keepKeyOne: true });
    if (!synthetic) {
      if (shown) this.heard.push(shown);
      this.recordLine("parent", shown);
      const kind = guardTurn(t, this.o.lang)?.kind;
      // On the consent call both the stop phrase and a generic "stop calling me" ask not to be called (nothing is being acted here).
      // Ruling R75: a soft "please stop" / "dừng lại" is not a refusal in the guard, but here it still asks not to be called.
      const stop = kind === "stop" || kind === "refusal" || (!kind && isSoftStop(t));
      if (!stop) {
        if (soundsLikeYes(t)) this.yes = true;
      } else if (!this.yes) {
        // A stop request before any yes wins: "Okay, stop calling me" is not a yes. Ruling R67: once a yes is heard, a stop
        // phrase is the parent practising or confirming it, never an opt-out.
        this.askedToStop = true;
      }
    }
    return this.enqueue((signal) => this.turn(shown, signal));
  }

  /**
   * The call ended. Returns the stored answer, or null when the call went unanswered (nothing recorded, so the second
   * try stays available). A parent who asked to stop (not just practising the phrase) is stored as agreed=false.
   */
  onHangup(): ConsentResult | null {
    if (!this.settled && this.askedToStop) this.emit(false, []);
    this.settled = true;
    this.dispose();
    return this.result;
  }

  private async turn(input: string, signal: AbortSignal): Promise<void> {
    if (this.settled) return;
    this.items.push({ kind: "user", text: input });
    const heard = this.takeInterruptNote();
    if (heard) this.items.push({ kind: "operator", text: heard });
    const holdEnd = silentEndGuard(this.items);
    const r = await runCharacterTurn({
      llm: this.o.llm,
      system: this.system,
      tools: [RECORD_CONSENT_TOOL, END_CALL_TOOL],
      items: this.items,
      signal,
      speaker: this.o.speaker,
      onUsage: this.o.onUsage,
      onError: this.o.onError,
      onTool: (call, ctx) => {
        if (this.settled) return { content: toolError("already_recorded"), isError: true, stop: true };
        // Never hang up on a parent who heard nothing this turn: the answer and the goodbye are said first (held once).
        if ((call.name === "record_consent" || call.name === "end_call") && holdEnd(ctx.spoken)) {
          return { content: toolError(NOTES.speakBeforeHangUp), isError: true };
        }
        if (call.name === "record_consent") {
          const p = RecordConsentInput.safeParse(call.input);
          if (!p.success) return { content: toolError("invalid_input"), isError: true };
          if (this.heard.length === 0) {
            // The parent never answered (only silence prompts): no answer to store; the call can be tried again.
            this.end("no_answer");
            return { content: toolOk({ recorded: false }), stop: true };
          }
          const agreed = p.data.agreed && this.yes && !this.askedToStop;
          const windows = agreed ? (p.data.windows.length ? [...new Set(p.data.windows)] : [...this.o.windows]) : [];
          this.emit(agreed, windows);
          this.end("consent_recorded");
          return { content: toolOk({ agreed }), stop: true };
        }
        if (call.name === "end_call") {
          const p = EndCallInput.safeParse(call.input);
          this.end(p.success ? p.data.reason : "done");
          return { content: toolOk(), stop: true };
        }
        return { content: toolError("unknown_tool"), isError: true };
      },
    });
    if (r.spoken.trim()) this.recordLine("consent", r.spoken);
    if (r.aborted || this.settled) return;
    if (r.failed) {
      // A technical problem is not an answer: nothing is recorded, so the scheduler may try another day.
      const line = consentFallbackLine(this.o.lang);
      this.o.speaker.say(r.spoken.trim() ? ` ${line}` : line, true);
      this.recordLine("consent", line);
      this.end("consent_fallback");
    }
  }

  private emit(agreed: boolean, windows: Window[]): void {
    if (this.result) return;
    this.result = { agreed, windows, heardText: this.heard.join("\n") };
    try {
      this.o.onConsent(this.result);
    } catch (err) {
      this.o.onError?.(err);
    }
  }

  private end(reason: string): void {
    if (this.settled) return;
    this.settled = true;
    this.o.requestEnd(reason);
  }

  private recordLine(speaker: TurnSpeaker, text: string): void {
    this.recordTo(this.o.record, speaker, text);
  }
}
