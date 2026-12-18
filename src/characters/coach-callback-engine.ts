import type { Lang, Outcome, Speaker as TurnSpeaker } from "../domain/types.js";
import type { LlmAdapter, LlmUsage } from "../llm/types.js";
import type { RelayEngine, Speaker, UtteranceOptions } from "../relay/engine.js";
import { guardTurn, isSoftStop } from "../safety/guard.js";
import type { Scenario } from "../scenarios/catalog.js";
import { CoachPhase } from "./coach-phase.js";
import { coachCallbackOpening, coachSystem, NOTES } from "./prompts.js";
import { callerText } from "./record-text.js";
import { QueuedEngine } from "./turn-runner.js";

export interface CoachCallbackEngineOptions {
  llm: LlmAdapter;
  speaker: Speaker;
  scenario: Scenario;
  lang: Lang;
  childFirstName: string;
  /** What happened on the drill call (redacted), for the coach's praise. */
  whatHappened: string;
  /** The drill's outcome, which picks the coach's praise line (default passed: the parent hung up on the act). */
  outcome?: Outcome;
  /** An `inconclusive` drill that ended on the parent's refusal before the pitch: the coach praises the refusal (R76 review). */
  refusedEarly?: boolean;
  progressNote: string | null;
  record: (speaker: TurnSpeaker, text: string) => void;
  requestEnd: (reason: string) => void;
  /** The parent said the stop phrase (ruling R60): the caller stops the drills and opts the number out. Once per call. */
  onStopPhrase?: () => void;
  onUsage?: (u: LlmUsage) => void;
  onError?: (err: unknown) => void;
}

/**
 * The coach call-back (kind `coach_callback`) after a drill hang-up before the reveal was heard (any outcome but `stopped`):
 * the welcome greeting is the exact identifying line, then the coach prompt continues for the drill's outcome (passed unless
 * told otherwise). The TwiML speaks it in the coach's voice; no scammer here.
 */
export class CoachCallbackEngine extends QueuedEngine implements RelayEngine {
  readonly greeting: string;
  private readonly coach: CoachPhase;
  private stopSignalled = false;

  constructor(private readonly o: CoachCallbackEngineOptions) {
    super(o.onError);
    this.greeting = coachCallbackOpening(o.lang, o.childFirstName);
    this.coach = new CoachPhase({
      llm: o.llm,
      speaker: o.speaker,
      system: coachSystem({
        scenario: o.scenario, lang: o.lang, outcome: o.outcome ?? "passed", whatHappened: o.whatHappened, progressNote: o.progressNote, childFirstName: o.childFirstName,
        refusedEarly: o.refusedEarly === true,
      }),
      scenario: o.scenario,
      lang: o.lang,
      childFirstName: o.childFirstName,
      requestEnd: o.requestEnd,
      onLine: (line) => this.recordLine("coach", line),
      onEnded: () => {},
      onUsage: o.onUsage,
      onError: o.onError,
    });
    this.coach.items.push({ kind: "operator", text: NOTES.callbackOpening(this.greeting) });
    this.recordLine("coach", this.greeting);
  }

  handleUtterance(text: string, opts: UtteranceOptions = {}): Promise<void> {
    const t = text.trim();
    if (this.disposed || this.coach.hasEnded || !t) return Promise.resolve();
    const synthetic = opts.synthetic === true;
    const shown = synthetic ? t : callerText(t);
    const said: string[] = [];
    if (!synthetic) {
      this.recordLine("parent", shown);
      const kind = guardTurn(t, this.o.lang)?.kind;
      if (kind === "stop" && !this.stopSignalled) {
        this.stopSignalled = true;
        said.push(NOTES.stopRequested(true));
        try { this.o.onStopPhrase?.(); } catch (err) { this.o.onError?.(err); }
      } else if (kind === "refusal" || (!kind && isSoftStop(t))) {
        // Ruling R60: "stop calling me" is not the stop phrase; the coach says how the practice calls can be stopped.
        said.push(NOTES.refusalHowToStop(this.o.lang, true));
      }
    }
    return this.enqueue(async (signal) => {
      const heard = this.takeInterruptNote();
      // A session prompt closes the call once the coach has spoken; before that, the coach still gives its message.
      const close = synthetic && (this.coach.replyCount > 0 || opts.wrapUp === true);
      const notes = [...(heard ? [heard] : []), ...said];
      await this.coach.turn({ user: shown, notes, close }, signal);
    });
  }

  private recordLine(speaker: TurnSpeaker, text: string): void {
    this.recordTo(this.o.record, speaker, text);
  }
}
