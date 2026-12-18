import type { Lang } from "../domain/types.js";
import type { AssistantItem, ConversationItem, LlmAdapter } from "../llm/types.js";
import type { RelayEngine, Speaker, UtteranceOptions } from "../relay/engine.js";
import { QueuedEngine } from "../characters/turn-runner.js";
import { HANG_UP_TOOL, MAX_PARENT_TURNS, parentSystem, pickupCue, type Persona } from "../sim/personas.js";
import { spokenOnly } from "../sim/run-sim.js";
import { QUIET_LINE, RIG_FALLBACK, RIG_GREETING, RIG_NOTES, rigConsentSystem, soundsLikeConsentCall } from "./prompts.js";

/**
 * The rig parent's replies per call. Twice the text sim's cap: a live call also answers silence checks, and speech recognition
 * can split one of the product's lines into two turns. At the cap the parent says goodbye and hangs up.
 */
export const RIG_MAX_TURNS = 2 * MAX_PARENT_TURNS;
/** The consent call is recognised from the product's first few turns only (its greeting says what it is). */
const CONSENT_LOOKAHEAD_TURNS = 3;

export interface RigEngineOptions {
  llm: LlmAdapter;
  speaker: Speaker;
  persona: Persona;
  lang: Lang;
  consent: "auto" | "always";
  requestEnd: (reason: string) => void;
  maxTurns?: number;
  /** The rig switched to the consent call (logged by the caller; never any text). */
  onConsentMode?: () => void;
  onError?: (err: unknown) => void;
}

/**
 * The AI parent on a call into the rig number. Each settled prompt from the product (its scammer, consent assistant or coach)
 * becomes one reply from the parent model: the persona's description for the call language (or the consent prompt), the
 * transcript so far, and the hang_up tool. A reply is said whole, once the model has finished, with stage directions dropped.
 * On hang_up the last line is said and the call ends.
 */
export class RigParentEngine extends QueuedEngine implements RelayEngine {
  readonly greeting: string;
  private readonly items: ConversationItem[];
  private mode: "persona" | "consent";
  private consentHeard = "";
  private callerTurns = 0;
  private replies = 0;
  private ended = false;
  private talkedOver: string | null = null;

  constructor(private readonly o: RigEngineOptions) {
    super(o.onError);
    this.greeting = RIG_GREETING[o.lang];
    this.mode = o.consent === "always" ? "consent" : "persona";
    // The parent already picked up and said the greeting (the welcome greeting Twilio spoke).
    this.items = [{ kind: "user", text: pickupCue(o.lang) }, { kind: "assistant", spoken: this.greeting, toolCalls: [] }];
  }

  /** "consent" once the call is recognised as the consent call (or the owner forced it). */
  get callMode(): "persona" | "consent" {
    return this.mode;
  }

  get turnsTaken(): number {
    return this.replies;
  }

  override interrupt(heard: string): void {
    this.talkedOver = heard;
    this.abortCurrent();
  }

  handleUtterance(text: string, opts: UtteranceOptions = {}): Promise<void> {
    const t = text.trim();
    if (this.disposed || this.ended || !t) return Promise.resolve();
    if (!opts.synthetic) {
      this.callerTurns++;
      if (this.mode === "persona" && this.o.consent === "auto" && this.callerTurns <= CONSENT_LOOKAHEAD_TURNS) {
        this.consentHeard = `${this.consentHeard} ${t}`;
        if (soundsLikeConsentCall(this.consentHeard, this.o.lang)) {
          this.mode = "consent";
          try { this.o.onConsentMode?.(); } catch (err) { this.o.onError?.(err); }
        }
      }
    }
    // A silence check reads as a quiet line; a wrap-up (still silent, or a call limit) asks for a goodbye.
    const input = opts.synthetic ? (opts.wrapUp ? null : QUIET_LINE[this.o.lang]) : t;
    return this.enqueue((signal) => this.turn(input, opts.wrapUp === true, signal));
  }

  private async turn(input: string | null, wrapUp: boolean, signal: AbortSignal): Promise<void> {
    if (this.ended) return;
    if (input) this.items.push({ kind: "user", text: input });
    if (this.talkedOver !== null) {
      this.items.push({ kind: "operator", text: RIG_NOTES.talkedOver(this.talkedOver) });
      this.talkedOver = null;
    }
    const last = wrapUp || this.replies + 1 >= (this.o.maxTurns ?? RIG_MAX_TURNS);
    if (last) this.items.push({ kind: "operator", text: RIG_NOTES.goodbye });
    const system = this.mode === "consent" ? rigConsentSystem(this.o.lang) : parentSystem(this.o.persona, this.o.lang);

    let assistant: AssistantItem | null = null;
    try {
      for await (const ev of this.o.llm.streamTurn({ system, tools: [HANG_UP_TOOL], items: this.items, signal })) {
        if (ev.type === "done") assistant = ev.assistant;
      }
    } catch (err) {
      if (signal.aborted) return; // talked over: the next turn answers what they said
      this.o.onError?.(err);
    }
    if (signal.aborted || this.disposed) return;
    this.replies++;
    const text = assistant ? spokenOnly(assistant.spoken) : "";
    const hangUp = assistant?.toolCalls.some((c) => c.name === HANG_UP_TOOL.name) ?? false;
    if (assistant) {
      this.items.push({ kind: "assistant", spoken: assistant.spoken, native: assistant.native, toolCalls: assistant.toolCalls });
      if (assistant.toolCalls.length) {
        this.items.push({ kind: "tool_results", results: assistant.toolCalls.map((c) => ({ toolCallId: c.id, content: JSON.stringify({ ok: true }), isError: false })) });
      }
    }
    const line = text || (hangUp ? "" : RIG_FALLBACK[this.o.lang]);
    if (!assistant) this.o.onError?.(new Error("rig parent model gave no reply"));
    if (line) this.o.speaker.say(line, true);
    if (hangUp || last) this.end(hangUp ? "parent_hung_up" : "parent_turn_limit");
  }

  private end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    this.o.requestEnd(reason);
  }
}
