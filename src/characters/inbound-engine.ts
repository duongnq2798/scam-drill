import type { Lang, Speaker as TurnSpeaker } from "../domain/types.js";
import type { ConversationItem, LlmAdapter, LlmUsage } from "../llm/types.js";
import type { RelayEngine, Speaker, UtteranceOptions } from "../relay/engine.js";
import { guardTurn, isSoftStop } from "../safety/guard.js";
import { inboundFallbackLine, inboundGreeting, inboundSystem, NOTES } from "./prompts.js";
import { callerText } from "./record-text.js";
import { END_CALL_TOOL, EndCallInput, OPT_OUT_TOOL, toolError, toolOk } from "./tools.js";
import { QueuedEngine, runCharacterTurn, silentEndGuard } from "./turn-runner.js";

/** The caller's language for a call into the drill number: Vietnamese for a +84 number, else English. */
export function inboundLang(fromE164: string): Lang {
  return fromE164.trim().startsWith("+84") ? "vi" : "en";
}

export interface InboundEngineOptions {
  llm: LlmAdapter;
  speaker: Speaker;
  lang: Lang;
  requestEnd: (reason: string) => void;
  /** The caller asked to stop: the caller of this engine stores an opt-out for the calling number's hash. Called once. */
  onOptOut: () => void;
  /** Optional transcript (redacted); inbound calls need not be stored. */
  record?: (speaker: TurnSpeaker, text: string) => void;
  onUsage?: (u: LlmUsage) => void;
  onError?: (err: unknown) => void;
}

/**
 * A call *into* the drill number: the welcome greeting explains the service, that a family member set it up and how to
 * stop; the model answers questions with the inbound prompt only (never a scammer). The stop phrase, or any clear
 * request to stop the guard recognises, records the opt-out in code before the model replies.
 */
export class InboundEngine extends QueuedEngine implements RelayEngine {
  readonly greeting: string;
  private readonly system: string;
  private readonly items: ConversationItem[] = [];
  private optedOut = false;
  private ended = false;

  constructor(private readonly o: InboundEngineOptions) {
    super(o.onError);
    this.greeting = inboundGreeting(o.lang);
    this.system = inboundSystem(o.lang);
    this.recordLine("consent", this.greeting);
  }

  handleUtterance(text: string, opts: UtteranceOptions = {}): Promise<void> {
    const t = text.trim();
    if (this.disposed || this.ended || !t) return Promise.resolve();
    const synthetic = opts.synthetic === true;
    const shown = synthetic ? t : callerText(t);
    let stopNow = false;
    if (!synthetic) {
      this.recordLine("parent", shown);
      // A call into the drill number is never a drill: "stop calling me" here means what it says, like the stop phrase.
      const kind = guardTurn(t, this.o.lang)?.kind;
      if (kind === "stop" || kind === "refusal" || (!kind && isSoftStop(t))) stopNow = this.optOut(); // R75: a soft stop too
    }
    return this.enqueue((signal) => this.turn(shown, stopNow, signal));
  }

  private optOut(): boolean {
    if (this.optedOut) return false;
    this.optedOut = true;
    try {
      this.o.onOptOut();
    } catch (err) {
      this.o.onError?.(err);
    }
    return true;
  }

  private async turn(input: string, stopNow: boolean, signal: AbortSignal): Promise<void> {
    if (this.ended) return;
    this.items.push({ kind: "user", text: input });
    const heard = this.takeInterruptNote();
    if (heard) this.items.push({ kind: "operator", text: heard });
    if (stopNow) {
      this.items.push({ kind: "operator", text: NOTES.inboundOptedOut });
    }
    const holdEnd = silentEndGuard(this.items);
    const r = await runCharacterTurn({
      llm: this.o.llm,
      system: this.system,
      tools: [OPT_OUT_TOOL, END_CALL_TOOL],
      items: this.items,
      signal,
      speaker: this.o.speaker,
      onUsage: this.o.onUsage,
      onError: this.o.onError,
      onTool: (call, ctx) => {
        if (call.name === "opt_out") {
          this.optOut();
          return { content: toolOk() };
        }
        // Never hang up on a caller who heard nothing this turn (an opt-out they asked for is confirmed first; held once).
        if (call.name === "end_call" && holdEnd(ctx.spoken)) return { content: toolError(NOTES.speakBeforeHangUp), isError: true };
        if (call.name === "end_call") {
          const p = EndCallInput.safeParse(call.input);
          this.end(p.success ? p.data.reason : "done");
          return { content: toolOk(), stop: true };
        }
        return { content: toolError("unknown_tool"), isError: true };
      },
    });
    if (r.spoken.trim()) this.recordLine("consent", r.spoken);
    if (r.aborted || this.ended) return;
    if (r.failed) {
      const line = inboundFallbackLine(this.o.lang, this.optedOut);
      this.o.speaker.say(r.spoken.trim() ? ` ${line}` : line, true);
      this.recordLine("consent", line);
      this.end("inbound_fallback");
    } else if (stopNow) {
      this.end("opted_out");
    }
  }

  private end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    this.o.requestEnd(reason);
  }

  private recordLine(speaker: TurnSpeaker, text: string): void {
    this.recordTo(this.o.record, speaker, text);
  }
}
