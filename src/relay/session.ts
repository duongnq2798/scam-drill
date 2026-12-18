import type { RelayEngine, Speaker } from "./engine.js";
import { endMessage, parseInbound, textMessage, type SetupMessage } from "./protocol.js";

export interface RelaySocket {
  send(data: string): void;
  close(code?: number): void;
  on(event: "message", cb: (data: unknown) => void): void;
  on(event: "close", cb: () => void): void;
}

export interface MiniLog {
  info(o: object, m?: string): void;
  warn(o: object, m?: string): void;
  error(o: object, m?: string): void;
  /** Optional: pino has it; test loggers may not. */
  debug?(o: object, m?: string): void;
}

/** What an engine may do to its own call: close it with one line (for example, the drill is over), and know its CallSid. */
export interface SessionControl {
  closeWith(line: string, reason: string): void;
  readonly callSid: string;
}
export type EngineFactory = (setup: SetupMessage, speaker: Speaker, requestEnd: (reason: string) => void, control: SessionControl) => Promise<RelayEngine | null>;

export interface SessionTiming {
  silenceMs: number;
  maxCallMs: number;
  hardEndGraceMs: number;
  /** Estimated TTS playback time per character, used to wait for speech to finish. */
  msPerChar: number;
  /** Cap on how long `end` waits for the goodbye to play. */
  maxEndDelayMs: number;
  /** Caller turns (speech or key presses) after which the agent wraps up. */
  maxCallerTurns: number;
  /** closeWith: longest wait for the closing line to play before end (hard bound if playback is never confirmed). */
  maxCloseMs: number;
  /** An unfinalized prompt that stops changing for this long is taken as the caller's whole turn. */
  partialSettleMs: number;
}

const DEFAULT_TIMING: SessionTiming = {
  silenceMs: 7000, maxCallMs: 600_000, hardEndGraceMs: 12_000, msPerChar: 65, maxEndDelayMs: 4000, maxCallerTurns: 40, maxCloseMs: 8000, partialSettleMs: 1800,
};
const MAX_BAD_FRAMES = 10;

export class RelaySession {
  private engine: RelayEngine | null = null;
  private settingUp = false;
  private closed = false;
  private ended = false;
  private muted = false;
  private inputHeld = false;
  /** When Twilio should be done speaking the welcome greeting (estimated from its length), in ms since the epoch. */
  private greetingEndsAt = 0;
  private badFrames = 0;
  /** The caller's words so far in a turn Twilio has not finalized (last=false). */
  private partial = "";
  private partialTimer: NodeJS.Timeout | null = null;
  /** A turn the session settled from partials: Twilio's late final for it must not be answered twice. */
  private settled = "";
  private settledAt = 0;
  /** What the character has sent of its current reply (since its last voice change): said again if Twilio's late final cut it off. */
  private replySent = "";
  /** An interrupt that may only be Twilio delivering the settled turn's late final (it arrives with that final). */
  private heldInterrupt: { heard: string; sent: string; timer: NodeJS.Timeout } | null = null;
  private endRequested: string | null = null;
  /** Set when the agent has been told to wrap up (silence or time limit); the next finished turn ends the call. */
  private closingReason: string | null = null;
  private lastUtteranceChars = 0;
  private callerTurns = 0;
  private silenceStage = 0;
  /** Call id of the engine this session is bound to (null until a setup is accepted). */
  private boundCallId: string | null = null;
  private endSentReason: string | null = null;
  private endTimer: NodeJS.Timeout | null = null;
  private silenceTimer: NodeJS.Timeout | null = null;
  private maxCallTimer: NodeJS.Timeout | null = null;
  private backstopTimer: NodeJS.Timeout | null = null;
  private timing: SessionTiming;

  constructor(private readonly o: {
    socket: RelaySocket; createEngine: EngineFactory; log: MiniLog; timing?: Partial<SessionTiming>;
    /** Per-call timing, read once a setup is accepted (before any call timer is armed); merged over `timing`. */
    timingFor?: (setup: SetupMessage) => Partial<SessionTiming> | undefined;
    /** callId is the call this session was bound to, or null if no setup was accepted. */
    onClosed?: (endReason: string, callId: string | null) => void;
  }) {
    this.timing = { ...DEFAULT_TIMING, ...o.timing };
    o.socket.on("message", (data) => this.onFrame(data));
    o.socket.on("close", () => this.onClose());
  }

  /**
   * Forwards a pre-built message on the socket (a voice change between turns). Sends nothing once the session is closed,
   * has sent `end`, or is muted by closeWith (ruling R19), like the speaker.
   */
  send(raw: string): void {
    if (this.closed || this.ended || this.muted) return;
    // A voice change (the scammer's line, then the coach's): what follows is the new voice's reply.
    this.replySent = "";
    try {
      this.o.socket.send(raw);
    } catch (err) {
      this.o.log.warn({ err }, "relay send failed");
    }
  }

  private readonly speaker: Speaker = {
    say: (token, last) => {
      if (this.closed || this.ended || this.muted) return;
      this.lastUtteranceChars += token.length;
      this.replySent += token;
      try {
        this.o.socket.send(textMessage(token, last));
      } catch (err) {
        this.o.log.warn({ err }, "relay send failed");
      }
      // A whole line said while the session waits for the caller (the offer once AMD says a person is there): the silence
      // clock restarts from the end of that line, so the caller is not checked on while it plays.
      if (last && this.silenceTimer) this.armSilence(token.length * this.timing.msPerChar + this.timing.silenceMs);
    },
  };

  private onFrame(data: unknown): void {
    if (this.closed) return;
    const raw = typeof data === "string" ? data : Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
    const msg = parseInbound(raw);
    if (!msg) {
      this.badFrames++;
      this.o.log.warn({ badFrames: this.badFrames }, "ignored malformed relay frame");
      if (this.badFrames >= MAX_BAD_FRAMES) this.o.socket.close(1007);
      return;
    }
    this.badFrames = 0;
    if (msg.type === "prompt" || msg.type === "interrupt") {
      // Diagnosis only (LOG_LEVEL=debug): what Twilio's speech recognition delivered, as sizes and flags, never the words.
      const said = msg.type === "prompt" ? msg.voicePrompt : (msg.utteranceUntilInterrupt ?? "");
      this.o.log.debug?.({ callId: this.boundCallId, frame: msg.type, last: msg.type === "prompt" ? msg.last : undefined, chars: [...said].length }, "relay frame");
    }
    switch (msg.type) {
      case "setup":
        this.onSetup(msg).catch((err: unknown) => this.o.log.error({ err }, "relay setup failed"));
        return;
      case "prompt":
        if (!this.engine) return;
        this.clearSilence();
        if (msg.last === false) {
          // Google may keep growing the utterance a settled turn came from: only the words after it are new.
          const fresh = this.freshSettled() ? afterSettled(this.settled, msg.voicePrompt) : msg.voicePrompt;
          if (!fresh.trim()) { this.rearmSilence(); return; }
          this.partial = mergeTranscript(this.partial, fresh);
          this.armPartialSettle();
          this.rearmSilence();
          return;
        }
        {
          this.clearPartialSettle();
          // Twilio's final for an utterance carries all of it: after a settled turn, only the words past that turn are new.
          // Not longer than the settled words: it is that turn's own final (Google may have revised a word), never a new turn.
          const fresh = this.freshSettled();
          const text = !fresh ? mergeTranscript(this.partial, msg.voicePrompt).trim()
            : wordCount(msg.voicePrompt) <= wordCount(this.settled) ? ""
              // Its first words rewritten by Google: it is still that turn's final; new words are only those heard as partials.
              : settledRest(this.settled, msg.voicePrompt) ?? this.partial.trim();
          this.partial = "";
          this.settled = "";
          if (fresh && !text && this.heldInterrupt) {
            // Twilio sends the late final as a barge-in and stops the reply the caller was waiting for: say the rest again.
            this.resendAfterLateFinal();
            return;
          }
          this.applyHeldInterrupt();
          this.callerInput(text);
        }
        return;
      case "interrupt":
        if (!this.engine) return;
        if (this.freshSettled() && !this.heldInterrupt) {
          // Held briefly: if the settled turn's own final comes with it, nobody barged in (Covered live run 2026-12-17).
          const heard = msg.utteranceUntilInterrupt ?? "";
          this.heldInterrupt = { heard, sent: this.replySent, timer: setTimeout(() => this.applyHeldInterrupt(), 400) };
          return;
        }
        this.interrupted(msg.utteranceUntilInterrupt ?? "");
        return;
      case "dtmf":
        if (!this.engine) return;
        this.clearSilence();
        this.callerInput(`[caller pressed ${msg.digit}]`);
        return;
      case "error":
        this.o.log.warn({ description: msg.description }, "conversation relay reported an error");
        return;
      case "info":
        return;
    }
  }

  private async onSetup(msg: SetupMessage): Promise<void> {
    if (this.engine || this.settingUp) return;
    this.settingUp = true;
    let engine: RelayEngine | null;
    try {
      engine = await this.o.createEngine(msg, this.speaker, (reason) => { this.endRequested = reason; }, {
        closeWith: (line, reason) => this.closeWith(line, reason), callSid: msg.callSid,
      });
    } catch (err) {
      this.o.log.error({ err, callSid: msg.callSid }, "engine factory failed; closing relay session");
      if (!this.closed) this.o.socket.close(1011);
      return;
    }
    if (this.closed) {
      engine?.dispose();
      return;
    }
    if (!engine) {
      this.o.log.warn({ callSid: msg.callSid }, "no engine for relay session; closing");
      this.o.socket.close(1008);
      return;
    }
    this.engine = engine;
    this.boundCallId = msg.customParameters?.callId ?? null;
    try {
      const own = this.o.timingFor?.(msg);
      if (own) this.timing = { ...this.timing, ...own };
    } catch (err) {
      this.o.log.warn({ err }, "relay timing lookup failed; default timing kept");
    }
    this.maxCallTimer = setTimeout(() => this.wrapUp("time_limit", "[call time limit reached: say one short sentence to wrap up and call end_call]"), this.timing.maxCallMs);
    // Twilio speaks the welcome greeting first; a caller who then says nothing still gets checked on.
    this.greetingEndsAt = Date.now() + engine.greeting.length * this.timing.msPerChar;
    this.armSilence(engine.greeting.length * this.timing.msPerChar + this.timing.silenceMs);
  }

  /**
   * The call layer holds caller input (until answering-machine detection decides): silence checks are suspended meanwhile, so
   * a parent who said "Hello" and waits is never checked on or hung up for silence. Releasing restarts the silence clock from zero.
   */
  holdInput(held: boolean): void {
    if (this.inputHeld === held) return;
    this.inputHeld = held;
    if (held) {
      this.clearSilence();
      return;
    }
    this.silenceStage = 0;
    // Answering-machine detection often decides while the welcome greeting is still playing: the silence clock starts when
    // the greeting ends, not at the verdict (Scam Drill consent calls 2026-12-18: a 14 s Vietnamese greeting, a "still
    // there?" over it, and a goodbye 22 s in, before the parent had a turn).
    if (!this.engine || this.engine.busy) return;
    this.armSilence(Math.max(0, this.greetingEndsAt - Date.now()) + this.timing.silenceMs);
  }

  /**
   * Caller input the call layer held back (for example until answering-machine detection said a person answered),
   * delivered now as a normal caller turn. Ignored before setup and once the call is closed or ending.
   */
  deliverCallerInput(text: string): void {
    if (!this.engine || this.closed || this.ended || this.muted) return;
    this.clearSilence();
    this.callerInput(text.trim());
  }

  /** Real input from the caller: speech or a key press. */
  private callerInput(text: string): void {
    if (!text) {
      this.rearmSilence();
      return;
    }
    this.silenceStage = 0;
    this.cancelSilenceGoodbye();
    this.callerTurns++;
    this.runTurn(text, false);
    if (this.callerTurns === this.timing.maxCallerTurns && this.closingReason === null) {
      this.wrapUp("turn_limit", "[call turn limit reached: say one short sentence to wrap up and call end_call]");
    }
  }

  private runTurn(text: string, synthetic: boolean, wrapUp = false): void {
    if (!this.engine || this.closed || this.ended || this.endTimer || this.muted) return;
    this.lastUtteranceChars = 0;
    this.replySent = "";
    this.engine.handleUtterance(text, wrapUp ? { synthetic, wrapUp } : { synthetic })
      .then(() => this.afterTurn())
      .catch((err: unknown) => this.o.log.error({ err }, "relay turn failed"));
  }

  /**
   * Stop the engine mid-turn (nothing more of that turn is sent), say one closing line, end the call once it
   * has played (at most maxCloseMs). Idempotent; a no-op once the call is ending (including the agent's own goodbye).
   */
  closeWith(line: string, reason: string): void {
    if (this.closed || this.ended || this.muted || this.endTimer) return;
    this.muted = true;
    this.closingReason = reason;
    this.engine?.dispose();
    this.clearSilence();
    this.clearBackstop();
    this.clearEndTimer();
    try {
      // A leading space keeps the line apart from any half-sent sentence still queued for speech.
      this.o.socket.send(textMessage(` ${line}`, true));
    } catch (err) {
      this.o.log.warn({ err }, "relay close line send failed");
    }
    this.endTimer = setTimeout(() => this.sendEnd(reason), Math.min(line.length * 70 + 600, this.timing.maxCloseMs));
  }

  private wrapUp(reason: string, instruction: string): void {
    this.closingReason = reason;
    this.runTurn(instruction, true, true);
    this.clearBackstop();
    this.backstopTimer = setTimeout(() => this.sendEnd(reason), this.timing.hardEndGraceMs);
  }

  private interrupted(heard: string): void {
    if (!this.engine) return;
    this.clearSilence();
    this.cancelSilenceGoodbye();
    this.engine.interrupt(heard);
    this.rearmSilence();
  }

  private applyHeldInterrupt(): void {
    const h = this.heldInterrupt;
    if (!h) return;
    clearTimeout(h.timer);
    this.heldInterrupt = null;
    if (this.closed || this.ended) return;
    this.interrupted(h.heard);
  }

  private resendAfterLateFinal(): void {
    const h = this.heldInterrupt!;
    clearTimeout(h.timer);
    this.heldInterrupt = null;
    const heard = h.heard.trim();
    const sent = h.sent.trimStart();
    // From the start of the word the cut fell in: "Dạ bác Lan ơ|i, tôi…" is said again from "ơi, tôi…".
    let cut = sent.startsWith(heard) ? heard.length : 0;
    if (cut > 0 && cut < sent.length && !/\s/.test(sent[cut]!) && !/\s/.test(sent[cut - 1]!)) cut = sent.lastIndexOf(" ", cut) + 1;
    const rest = sent.slice(cut).trim();
    this.o.log.info({ callId: this.boundCallId, chars: [...rest].length }, "relay reply said again after a late final");
    if (!rest || this.muted) { this.rearmSilence(); return; }
    this.speaker.say(` ${rest}`, true);
    const ending = this.endRequested ?? this.closingReason;
    if (this.endTimer && ending !== null) {
      // The cut reply was a goodbye: the call ends once the rest has played, not when the cut reply would have.
      this.clearEndTimer();
      this.lastUtteranceChars = rest.length;
      this.endAfterSpeech(ending);
      return;
    }
    this.armSilence(rest.length * this.timing.msPerChar + this.timing.silenceMs);
  }

  /**
   * Google may never finalize a turn (Covered live runs 2026-12-15 and 12-17: the caller spoke for 30 s, no final came, the
   * call was judged silent and hung up): once the partial words stop changing, they are the caller's turn.
   */
  private armPartialSettle(): void {
    this.clearPartialSettle();
    this.partialTimer = setTimeout(() => {
      this.partialTimer = null;
      const text = this.partial.trim();
      this.partial = "";
      if (!text || this.closed || this.ended) return;
      // Words of the same utterance already settled stay settled: a second settle carries them too.
      this.settled = this.freshSettled() ? `${this.settled} ${text}` : text;
      this.settledAt = Date.now();
      this.o.log.info({ callId: this.boundCallId, chars: [...text].length }, "relay turn settled from partial prompts");
      this.callerInput(text);
    }, this.timing.partialSettleMs);
  }

  /** Twilio's final for a settled turn comes within seconds; after 10 s a final is a new utterance. */
  private freshSettled(): boolean {
    return this.settled !== "" && Date.now() - this.settledAt < 10_000;
  }

  private clearPartialSettle(): void {
    if (this.partialTimer) clearTimeout(this.partialTimer);
    this.partialTimer = null;
  }

  /** Re-arm the silence timer after input that did not start a turn. */
  private rearmSilence(): void {
    if (!this.engine || this.engine.busy) return;
    this.armSilence(this.timing.silenceMs);
  }

  private armSilence(delayMs: number): void {
    if (this.closed || this.ended || this.endTimer || this.closingReason !== null) return;
    this.clearSilence();
    if (this.inputHeld) return; // nobody is being waited on yet: no silence checks while input is held
    this.silenceTimer = setTimeout(() => this.onSilence(), delayMs);
  }

  private afterTurn(): void {
    if (this.closed || this.ended || this.endTimer || this.engine?.busy) return;
    const reason = this.endRequested ?? this.closingReason;
    if (reason !== null) {
      this.endAfterSpeech(reason);
      return;
    }
    this.armSilence(this.lastUtteranceChars * this.timing.msPerChar + this.timing.silenceMs);
  }

  /**
   * The caller spoke during the silence goodbye — while it streams or while it plays — so they are there:
   * do not hang up on them. The goodbye's own end_call belongs to that wrap-up, so it is dropped too.
   * Other endings (the caller's own end_call, time or turn limits) stay in force.
   */
  private cancelSilenceGoodbye(): void {
    if (this.closingReason !== "silence" || this.ended) return;
    this.closingReason = null;
    this.endRequested = null;
    this.silenceStage = 0;
    this.clearBackstop();
    this.clearEndTimer();
  }

  /** `end` cuts the audio, and streaming finishes before playback does: wait for the goodbye to play (capped). */
  private endAfterSpeech(reason: string): void {
    this.clearSilence();
    const delay = Math.min(this.lastUtteranceChars * this.timing.msPerChar, this.timing.maxEndDelayMs);
    this.endTimer = setTimeout(() => this.sendEnd(reason), delay);
  }

  private onSilence(): void {
    this.silenceTimer = null;
    if (this.inputHeld) return;
    this.silenceStage++;
    if (this.silenceStage === 1) {
      this.runTurn("[the caller has been silent for a while: briefly check they are still there]", true);
    } else {
      this.wrapUp("silence", "[the caller is still silent: say a short goodbye and call end_call]");
    }
  }

  private clearSilence(): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
  }

  private clearBackstop(): void {
    if (this.backstopTimer) clearTimeout(this.backstopTimer);
    this.backstopTimer = null;
  }

  private clearEndTimer(): void {
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
  }

  private sendEnd(reason: string): void {
    if (this.ended || this.closed) return;
    this.ended = true;
    this.clearPartialSettle();
    this.endSentReason = reason;
    this.clearSilence();
    this.clearBackstop();
    this.clearEndTimer();
    if (this.maxCallTimer) clearTimeout(this.maxCallTimer);
    this.maxCallTimer = null;
    try {
      this.o.socket.send(endMessage({ reason }));
    } catch (err) {
      this.o.log.warn({ err }, "relay end send failed");
    }
    this.o.log.info({ reason }, "relay session end sent");
  }

  private onClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearSilence();
    this.clearPartialSettle();
    if (this.heldInterrupt) clearTimeout(this.heldInterrupt.timer);
    this.heldInterrupt = null;
    this.clearBackstop();
    this.clearEndTimer();
    if (this.maxCallTimer) clearTimeout(this.maxCallTimer);
    this.engine?.dispose();
    this.o.onClosed?.(this.endRequested ?? this.endSentReason ?? "caller_hangup", this.boundCallId);
  }
}

const wordCount = (s: string) => norm(s).split(" ").filter(Boolean).length;
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Twilio's docs do not say whether an unfinalized prompt carries the whole utterance so far or only new words: a text that
 * grows from (or revises) the one before replaces it; anything else is appended.
 */
export function mergeTranscript(prev: string, next: string): string {
  if (!prev) return next;
  const a = norm(prev), b = norm(next);
  if (!b) return prev;
  if (b.startsWith(a) || a.startsWith(b) || a.split(" ")[0] === b.split(" ")[0]) return next;
  // Google's partials are the whole utterance so far, and it revises words as it goes, the first one too ("Dạ là Lan" came
  // back as "A lô, là Lan đây"; Scam Drill consent calls 2026-12-18). Sharing most of the earlier words makes it the same
  // utterance, revised: take the newer one. Appending it repeated the parent's words until a turn ran to 4,000 characters.
  const prevWords = a.split(" ").filter(Boolean);
  const nextWords = new Set(b.split(" ").filter(Boolean));
  if (prevWords.filter((w) => nextWords.has(w)).length * 2 >= prevWords.length) return next;
  return `${prev.trimEnd()} ${next.trimStart()}`;
}

/**
 * The words of `text` past a turn the session already settled, when `text` is the same utterance grown on (Google can
 * revise a word, so it is matched on its first words, not letter for letter); all of `text` when it is a new utterance.
 */
export function afterSettled(settled: string, text: string): string {
  return settledRest(settled, text) ?? text;
}

/**
 * The words of `text` after the settled ones, or null when `text` does not look like the same utterance. Google rewrites
 * words as it goes ("em bịbị sốt" became "Dạ em bị sốt"), so the settled turn's last word is looked for near where it
 * should be; failing that, the same first two words count it as the same utterance.
 */
function settledRest(settled: string, text: string): string | null {
  if (!settled) return null;
  const s = norm(settled).split(" ").filter(Boolean);
  const raw = text.trim().split(/\s+/);
  const t = raw.map((w) => norm(w));
  const last = s[s.length - 1];
  for (let i = Math.max(0, s.length - 3); i < Math.min(t.length, s.length + 3); i++) {
    if (t[i] === last) return raw.slice(i + 1).join(" ").replace(/^[^\p{L}\p{N}]+/u, "").trim();
  }
  const head = Math.min(2, s.length);
  const tw = t.filter(Boolean);
  if (tw.length >= head && s.slice(0, head).join(" ") === tw.slice(0, head).join(" ")) {
    return raw.slice(s.length).join(" ").replace(/^[^\p{L}\p{N}]+/u, "").trim();
  }
  return null;
}
