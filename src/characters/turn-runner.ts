import type { AssistantItem, ConversationItem, LlmAdapter, LlmToolCall, LlmToolDef, LlmUsage } from "../llm/types.js";
import type { Speaker as TurnSpeaker } from "../domain/types.js";
import type { Speaker } from "../relay/engine.js";
import { takeSentence } from "../safety/breaks.js";
import { redact } from "../safety/redact.js";

/** What an engine answers for one tool call: the result the model reads, and whether the turn must stop here. */
export interface ToolVerdict {
  content: string;
  isError?: boolean;
  /** No further model round in this turn (end_call, a reveal, a recorded consent). */
  stop?: boolean;
}

export interface CharacterTurnResult {
  /** Everything spoken in this turn (partial if interrupted). */
  spoken: string;
  /** The caller talked over the turn, or the engine aborted it (a reveal): nothing more was said. */
  aborted: boolean;
  /** The model failed, refused, was cut off, or never spoke: the engine says its fixed line instead. */
  failed: boolean;
}

/**
 * Ruling R72: a screen on what a character says. Text is held until a sentence ends (or a long run reaches a space) and each
 * held sentence is checked before it is spoken; a sentence the check refuses is never spoken.
 */
export interface SpeechScreen {
  /** The label of the first break or narration pattern the sentence matches, or null when it may be spoken. */
  check: (sentence: string) => string | null;
  /** The operator note for the one retry round after a sentence was held back. */
  retryNote: string;
  /** The fixed in-character line said when the retry round is held back too. */
  fallbackLine: string;
  /** Says the fallback line instead of the turn's speaker (the drill's speaker would count it as the pitch: review M7). */
  fallbackSpeaker?: Speaker;
  /** Called with the pattern's label each time a sentence is held back (log the label only, never the text). */
  onBlocked?: (label: string) => void;
}

/** A sentence that runs this long without an end is released at its last space. */
export const SCREEN_MAX_CHARS = 120;
/** Words carried from a piece cut short into the next check: the longest pattern on the list is five words. */
const CARRY_WORDS = 6;

/** The last words of a piece that did not end a sentence, without leading punctuation (a sentence-start pattern needs a real start). */
function cutCarry(text: string): string {
  if (/[.?!…]["”’')\]]*\s*$|\n\s*$/u.test(text)) return "";
  const words = text.split(/(?<=\s)(?=\S)/u);
  return words.slice(-CARRY_WORDS).join("").replace(/^[^\p{L}\p{N}]+/u, "");
}

/**
 * One character turn, adapted from Covered's proven streaming loop: stream text to the speaker (sentence by sentence through
 * the screen, when there is one), never speak text buffered after an abort, answer every tool call (unanswered ones get a
 * not-executed result so history stays valid), and run another model round only when nothing has been said yet and no tool
 * asked to stop. A sentence the screen refuses aborts its round: the model gets the screen's note and one retry round; when
 * that is refused too, the screen's fixed line is said.
 */
export async function runCharacterTurn(o: {
  llm: LlmAdapter;
  system: string;
  tools: LlmToolDef[];
  items: ConversationItem[];
  signal: AbortSignal;
  speaker: Speaker;
  /** `spoken`: whether anything has been said aloud in this turn so far (this round included). */
  onTool: (call: LlmToolCall, ctx: { spoken: boolean }) => ToolVerdict;
  onUsage?: (u: LlmUsage) => void;
  onError?: (err: unknown) => void;
  maxRounds?: number;
  screen?: SpeechScreen;
  /**
   * Ruling R72: after a round that only called tools (nothing said, nothing stopped), the next round may not call a tool, so
   * the model must speak. The scammer act uses it: the model tends to call report_state alone, then again, and say nothing.
   */
  forceSpeech?: boolean;
  /** With forceSpeech: the operator note for one more round after a reply with no words and no tool call. */
  speakNote?: string;
}): Promise<CharacterTurnResult> {
  const { llm, system, tools, items, signal, speaker, screen } = o;
  let spoken = "";
  const keepPartial = (text: string) => {
    if (text.trim()) items.push({ kind: "assistant", spoken: text, toolCalls: [] });
    spoken += text;
  };
  /** A line cut off mid-stream is closed (last=true) so the next text, or a voice change, starts a new utterance. */
  const closeAborted = (roundText: string): CharacterTurnResult => {
    if (roundText) speaker.say("", true);
    return { spoken, aborted: true, failed: false };
  };
  /** The turn ended; when nothing was said it failed, and the reason (never the text) goes to onError. */
  const silentFailure = (): CharacterTurnResult => {
    const failed = !spoken.trim();
    if (failed) o.onError?.(new Error("model said nothing"));
    return { spoken, aborted: false, failed };
  };
  let maxRounds = o.maxRounds ?? 2;
  let retried = false;
  let toolChoice: "none" | undefined;
  let nudged = false;
  for (let round = 0; round < maxRounds; round++) {
    let roundText = "";
    let held = "";
    let blocked: string | null = null;
    let done: { assistant: AssistantItem; stopReason: string; usage?: LlmUsage } | null = null;
    const release = (piece: string) => {
      if (!piece) return;
      speaker.say(piece, false);
      roundText += piece;
    };
    /**
     * Speaks a held piece once the screen lets it through; false (and `blocked` set) when it is refused. A piece cut short
     * of a sentence end is checked again with the next one: the next check starts at its last words, so a pattern split by
     * the cut ("đã vào" | "vai") is caught, and a word's partner before the cut ("lệnh triệu" | "tập") is seen (review I1).
     */
    let carry = "";
    const pass = (piece: string): boolean => {
      const label = screen && piece.trim() ? screen.check(carry + piece) : null;
      if (label) {
        blocked = label;
        return false;
      }
      release(piece);
      carry = cutCarry(carry + piece);
      return true;
    };
    try {
      for await (const ev of llm.streamTurn({ system, tools, items, signal, ...(toolChoice ? { toolChoice } : {}) })) {
        if (ev.type === "text") {
          if (signal.aborted) break;
          if (!ev.delta) continue;
          if (!screen) {
            release(ev.delta);
            continue;
          }
          held += ev.delta;
          for (let t = takeSentence(held, SCREEN_MAX_CHARS); t; t = takeSentence(held, SCREEN_MAX_CHARS)) {
            held = t.rest;
            if (!pass(t.piece)) break;
          }
          if (blocked) break; // stop reading: nothing more of this round is spoken
        } else {
          done = ev;
        }
      }
    } catch (err) {
      keepPartial(roundText);
      if (signal.aborted) return closeAborted(roundText);
      if (roundText) speaker.say("", true);
      o.onError?.(err);
      return { spoken, aborted: false, failed: true };
    }
    // The last sentence (no space after its end) is checked once the reply is complete.
    if (!blocked && done && !signal.aborted && held) pass(held);
    if (blocked && screen) {
      keepPartial(roundText);
      if (signal.aborted) return closeAborted(roundText);
      if (roundText) speaker.say("", true);
      try { screen.onBlocked?.(blocked); } catch (err) { o.onError?.(err); }
      if (retried) {
        // The retry was refused too: the fixed in-character line instead (its tool calls never run).
        (screen.fallbackSpeaker ?? speaker).say(screen.fallbackLine, true);
        keepPartial(screen.fallbackLine);
        return { spoken, aborted: false, failed: false };
      }
      retried = true;
      maxRounds++;
      // A held-back forced round keeps its tool choice: its state was reported the round before, and a retry with tools would
      // just report it again and say nothing (review I2). An unforced round's retry may report the state.
      items.push({ kind: "operator", text: screen.retryNote });
      continue;
    }
    if (!done || signal.aborted) {
      keepPartial(roundText);
      if (signal.aborted) return closeAborted(roundText);
      o.onError?.(new Error("LLM stream ended without a final message"));
      return { spoken, aborted: false, failed: true };
    }
    if (done.usage) {
      try { o.onUsage?.(done.usage); } catch (err) { o.onError?.(err); }
    }
    if (roundText) speaker.say("", true);
    spoken += roundText;
    items.push(done.assistant);
    const calls = done.assistant.toolCalls;
    if (done.stopReason === "refusal" || done.stopReason === "max_tokens") {
      // A refusal or truncated output: no tool call in it runs.
      if (calls.length) {
        items.push({ kind: "tool_results", results: calls.map((c) => ({ toolCallId: c.id, content: JSON.stringify({ ok: false, error: "not_executed" }), isError: true })) });
      }
      o.onError?.(new Error(`model stopped: ${done.stopReason}`));
      return { spoken, aborted: false, failed: true };
    }
    if (calls.length === 0 && !spoken.trim() && o.forceSpeech && o.speakNote && !nudged) {
      // An empty reply (sim, 2026-12-14): drop it, tell the model to speak, and give it one more round.
      items.pop();
      items.push({ kind: "operator", text: o.speakNote });
      nudged = true;
      toolChoice = undefined;
      maxRounds = Math.max(maxRounds, round + 2);
      continue;
    }
    if (calls.length === 0) return silentFailure();
    let stop = false;
    const said = spoken.trim() !== "";
    const results = calls.map((call) => {
      let v: ToolVerdict;
      try {
        v = o.onTool(call, { spoken: said });
      } catch (err) {
        o.onError?.(err);
        v = { content: JSON.stringify({ ok: false, error: "tool_failed" }), isError: true };
      }
      if (v.stop) stop = true;
      return { toolCallId: call.id, content: v.content, isError: v.isError ?? false };
    });
    items.push({ kind: "tool_results", results });
    if (stop || spoken.trim()) return { spoken, aborted: false, failed: false };
    if (signal.aborted) return { spoken, aborted: true, failed: false };
    if (o.forceSpeech) toolChoice = "none";
  }
  return silentFailure();
}

/**
 * Covered 9ea7c55 (live run 2026-12-17: the model ended the call without a word, and the caller heard silence and a hang-up):
 * the check for one turn's ending tools. Returns true when an ending tool must be held back because nothing has been said in
 * this turn yet: every ending call of the first such round, never a later round, so the model gets one round to speak.
 * Calls of one round arrive while the turn's items keep the same length; the next round has pushed its own reply.
 */
export function silentEndGuard(items: readonly unknown[]): (spoken: boolean) => boolean {
  let heldAt = -1;
  return (spoken) => {
    if (spoken) return false;
    if (heldAt === -1) heldAt = items.length;
    return heldAt === items.length;
  };
}

/**
 * The queue every character engine shares: one turn at a time, in arrival order; `busy` while any is queued or running;
 * interrupt and dispose abort the turn in flight. Engines put the work of a turn in `enqueue`.
 */
export abstract class QueuedEngine {
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  private controller: AbortController | null = null;
  private interruptHeard: string | null = null;
  protected disposed = false;

  constructor(protected readonly reportError?: (err: unknown) => void) {}

  get busy(): boolean {
    return this.pending > 0;
  }

  interrupt(heard: string): void {
    this.interruptHeard = heard;
    this.controller?.abort();
  }

  dispose(): void {
    this.disposed = true;
    this.controller?.abort();
  }

  /** Redacts and records one line (hooks never break a call); returns the stored line, or null when nothing is left. */
  protected recordTo(record: ((speaker: TurnSpeaker, text: string) => void) | undefined, speaker: TurnSpeaker, text: string): string | null {
    const line = redact(text).trim();
    if (!line || !record) return line || null;
    try {
      record(speaker, line);
    } catch (err) {
      this.reportError?.(err);
    }
    return line;
  }

  /** Stops the turn in flight now (a reveal), without the interrupt note. */
  protected abortCurrent(): void {
    this.controller?.abort();
  }

  /** The operator note for the model after the caller talked over it, once; null when they did not. */
  protected takeInterruptNote(): string | null {
    if (this.interruptHeard === null) return null;
    const heard = this.interruptHeard.trim();
    this.interruptHeard = null;
    return heard
      ? `The parent interrupted you. They only heard: "${heard}". Respond to what they just said.`
      : "The parent interrupted you before hearing your last reply. Respond to what they just said.";
  }

  protected enqueue(work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    this.pending++;
    this.chain = this.chain
      .then(async () => {
        if (this.disposed) return;
        const controller = new AbortController();
        this.controller = controller;
        try {
          await work(controller.signal);
        } finally {
          if (this.controller === controller) this.controller = null;
        }
      })
      .catch((err) => this.reportError?.(err))
      .finally(() => {
        this.pending--;
      });
    return this.chain;
  }
}
