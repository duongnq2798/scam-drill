import type { Lang } from "../domain/types.js";
import type { ConversationItem, LlmAdapter, LlmUsage } from "../llm/types.js";
import type { Speaker } from "../relay/engine.js";
import type { Scenario } from "../scenarios/catalog.js";
import { coachFallbackLine, NOTES } from "./prompts.js";
import { END_CALL_TOOL, EndCallInput, toolError, toolOk } from "./tools.js";
import { runCharacterTurn } from "./turn-runner.js";

/** After this many coach replies the coach is told to close, and the call ends after that reply whatever the model does. */
export const MAX_COACH_REPLIES = 4;

export interface CoachPhaseOptions {
  llm: LlmAdapter;
  speaker: Speaker;
  system: string;
  scenario: Scenario;
  lang: Lang;
  childFirstName: string;
  requestEnd: (reason: string) => void;
  /** A finished coach line (the caller redacts and records it). */
  onLine: (text: string) => void;
  onEnded: () => void;
  onUsage?: (u: LlmUsage) => void;
  onError?: (err: unknown) => void;
}

/**
 * The coach's side of a call, shared by the drill's reveal and the coach call-back: its own history, end_call as its
 * only tool, a bounded number of replies, and a fixed line (the reveal and the rule) if the model fails.
 */
export class CoachPhase {
  readonly items: ConversationItem[] = [];
  private replies = 0;
  private ended = false;
  private spokenOnce = false;

  constructor(private readonly o: CoachPhaseOptions) {}

  get hasEnded(): boolean {
    return this.ended;
  }

  get replyCount(): number {
    return this.replies;
  }

  /**
   * True once a coach reply (which says it was a practice call) has streamed to its end without being cut off, or the
   * fixed fallback line has been said. Before that the parent may not have heard the reveal.
   */
  get revealSpoken(): boolean {
    return this.spokenOnce;
  }

  /**
   * One coach reply. `user` is the (already redacted) input or a bracketed system prompt; `notes` are operator notes;
   * `close` asks for the goodbye and ends the call after this reply even if the model never calls end_call.
   */
  async turn(input: { user: string; notes?: string[]; close?: boolean }, signal: AbortSignal): Promise<void> {
    if (this.ended) return;
    this.replies++;
    const close = input.close === true || this.replies >= MAX_COACH_REPLIES;
    const notes = [...(input.notes ?? [])];
    if (!this.spokenOnce && this.replies > 1) notes.push(NOTES.coachOpeningCutOff);
    if (close && !notes.some((n) => n.includes("end_call"))) notes.push(NOTES.coachClose);
    this.items.push({ kind: "user", text: input.user });
    for (const n of notes) this.items.push({ kind: "operator", text: n });

    let spokeThisTurn = false;
    const r = await runCharacterTurn({
      llm: this.o.llm,
      system: this.o.system,
      tools: [END_CALL_TOOL],
      items: this.items,
      signal,
      speaker: {
        say: (token, last) => {
          if (token.trim()) spokeThisTurn = true;
          this.o.speaker.say(token, last);
        },
      },
      onUsage: this.o.onUsage,
      onError: this.o.onError,
      onTool: (call) => {
        if (call.name !== "end_call") return { content: toolError("unknown_tool"), isError: true };
        // Never end before the parent has heard the reveal: speak it first.
        if (!this.spokenOnce && !spokeThisTurn) return { content: toolError(NOTES.speakBeforeEnd), isError: true };
        const p = EndCallInput.safeParse(call.input);
        this.end(p.success ? p.data.reason : "done");
        return { content: toolOk(), stop: true };
      },
    });
    if (r.spoken.trim()) this.o.onLine(r.spoken);
    if (r.aborted) return;
    if (r.failed) {
      const line = coachFallbackLine({ lang: this.o.lang, childFirstName: this.o.childFirstName, scenario: this.o.scenario });
      this.o.speaker.say(r.spoken.trim() ? ` ${line}` : line, true);
      this.items.push({ kind: "assistant", spoken: line, toolCalls: [] });
      this.o.onLine(line);
      this.spokenOnce = true;
      this.end("coach_fallback");
      return;
    }
    if (r.spoken.trim()) this.spokenOnce = true;
    if (close) this.end("coach_done");
  }

  private end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    this.o.requestEnd(reason);
    this.o.onEnded();
  }
}
