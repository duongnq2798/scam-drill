import type { Repo } from "../domain/repo.js";
import type { RelayEngine, UtteranceOptions } from "../relay/engine.js";
import type { MiniLog } from "../relay/session.js";
import type { Clock } from "../shared/clock.js";
import type { CallEnd } from "./call-end.js";
import type { CallRow } from "../domain/types.js";
import { AMD_TIMEOUT_SEC, TIME_LIMIT_SEC, type Dialer } from "./dialer.js";
import type { SpendGuard } from "./spend.js";

/**
 * No AMD verdict this long after the relay connected: the call counts as answered by a person. Twilio reports `unknown` once its
 * own detection times out (AMD_TIMEOUT_SEC after the answer, which comes before the relay connects), so this is only a backstop.
 */
export const AMD_FALLBACK_MS = AMD_TIMEOUT_SEC * 1000 + 2_000;
/** Twilio said the call completed but the relay socket has not closed this long after: the engine's ending runs anyway. */
export const RELAY_CLOSE_GRACE_MS = 45_000;

const FINAL = new Set(["completed", "busy", "no-answer", "failed", "canceled"]);

/** What the relay socket gives the live call for its engine. */
export interface Binding {
  /** A person answered: let the held caller input through. */
  release(): void;
  /** A machine answered: speak nothing more. */
  mute(): void;
  /** The relay closed: store the engine's verdict and run the follow-ups (called at most once). */
  end(): Promise<void>;
}

interface Live {
  callId: string;
  to: string | null;
  amd: "pending" | "human" | "machine";
  binding: Binding | null;
  fallback: NodeJS.Timeout | null;
  closeGrace: NodeJS.Timeout | null;
}

/** What HeldEngine tells the relay session. */
export interface HoldHooks {
  /** RelaySession.deliverCallerInput: the held input, as one caller turn. */
  deliver(text: string): void;
  /** RelaySession.holdInput: silence checks pause while input is held. */
  hold(held: boolean): void;
  /** The parent answered with a short greeting while AMD still listened: the call may be taken as a person's. */
  greeted?(): void;
}

/**
 * Holds a call's input until answering-machine detection decides, so a scam line is never spoken onto a voicemail (spec: hang up,
 * no message): DrillEngine speaks first after the parent's "Hello", which a voicemail greeting would also trigger. Synthetic
 * session prompts are dropped while held; real caller input is kept and delivered as one turn once a person is confirmed.
 */
export class HeldEngine implements RelayEngine {
  private held = true;
  private muted = false;
  private queue: string[] = [];

  constructor(private readonly inner: RelayEngine, private readonly hooks: HoldHooks) {
    hooks.hold(true);
  }

  get greeting(): string {
    return this.inner.greeting;
  }

  get busy(): boolean {
    return this.inner.busy;
  }

  handleUtterance(text: string, opts?: UtteranceOptions): Promise<void> {
    if (this.muted) return Promise.resolve();
    if (this.held) {
      if (!opts?.synthetic && text.trim()) {
        this.queue.push(text.trim());
        // "A lô?" is a person picking up, not a voicemail greeting: it need not wait for the verdict (Covered 4c5bf99).
        if (isShortGreeting(text)) this.hooks.greeted?.();
      }
      return Promise.resolve();
    }
    return this.inner.handleUtterance(text, opts);
  }

  interrupt(heard: string): void {
    if (!this.held && !this.muted) this.inner.interrupt(heard);
  }

  dispose(): void {
    this.inner.dispose();
  }

  release(): void {
    if (!this.held || this.muted) return;
    this.held = false;
    const text = this.queue.join(" ");
    this.queue = [];
    this.hooks.hold(false);
    if (text) this.hooks.deliver(text);
  }

  mute(): void {
    this.muted = true;
    this.queue = [];
    this.inner.dispose();
  }
}

/**
 * The calls this process dialed and the relay sessions bound to them. It turns Twilio's callbacks (async AMD, status) and the
 * relay's close into one ending per call through CallEnd, whatever order they arrive in; spend is metered once per call from
 * the final status callback's duration.
 */
export class LiveCalls {
  private readonly live = new Map<string, Live>();

  constructor(private readonly d: {
    repo: Repo; dialer: Dialer; spend: SpendGuard; callEnd: CallEnd; clock: Pick<Clock, "now">; log: MiniLog; amdFallbackMs?: number;
    relayCloseGraceMs?: number;
  }) {}

  /** placeCall dialed the call with AMD: its relay input is held until the verdict. `to` stays in memory, for pricing only. */
  dialed(callId: string, _callSid: string, to: string): void {
    this.live.set(callId, { callId, to, amd: "pending", binding: null, fallback: null, closeGrace: null });
  }

  /**
   * A relay session's engine for the call. Returns true while input must be held (AMD pending, or a machine: then it is muted).
   * A call this process did not dial (a restart in between) is not held.
   */
  bind(callId: string, b: Binding): boolean {
    let l = this.live.get(callId);
    if (!l) {
      l = { callId, to: null, amd: "human", binding: null, fallback: null, closeGrace: null };
      this.live.set(callId, l);
    }
    l.binding = b;
    if (l.amd === "machine") {
      b.mute();
      return true;
    }
    if (l.amd === "pending") {
      const entry = l;
      entry.fallback = setTimeout(() => {
        try {
          this.human(entry);
        } catch (err) {
          this.logError(callId, err, "AMD fallback release failed");
        }
      }, this.d.amdFallbackMs ?? AMD_FALLBACK_MS);
      entry.fallback.unref?.();
      return true;
    }
    return false;
  }

  /**
   * The parent answered with a short greeting while AMD still listened. A noisy line keeps DetectMessageEnd from ever hearing
   * the silence after "Hello?", so it waits its full 30 s and says machine (Covered live runs 2026-12-15 to 12-17: 4 of 5
   * calls on the owner's phone): the call counts as a person's now, and the late verdict is ignored as a duplicate.
   */
  greeted(callId: string): void {
    const l = this.live.get(callId);
    if (!l || l.amd !== "pending") return;
    this.d.log.info({ callId }, "short greeting before the AMD verdict: the call counts as a person");
    this.human(l);
  }

  /** Async AMD: `machine_*` or `fax` hangs up and closes the call `voicemail`; `human` and `unknown` count as a person. */
  async onAmd(callId: string, p: { callSid: string; answeredBy: string }): Promise<boolean> {
    const row = this.d.repo.callById(callId);
    if (!row || (row.callSid !== null && row.callSid !== p.callSid)) return false;
    let l = this.live.get(callId);
    if (!l) {
      if (row.outcome !== null) return true; // late: the call already ended
      l = { callId, to: null, amd: "pending", binding: null, fallback: null, closeGrace: null };
      this.live.set(callId, l);
    }
    if (l.amd !== "pending") return true; // duplicate
    if (/^(machine|fax)/.test(p.answeredBy)) {
      l.amd = "machine";
      this.clearFallback(l);
      l.binding?.mute();
      await this.d.dialer.hangup(p.callSid);
      await this.d.callEnd.unanswered(row, "voicemail");
    } else {
      this.human(l);
    }
    return true;
  }

  /**
   * Status callbacks. Final statuses meter the call once. no-answer, busy, failed and canceled close it `no_answer` (it was
   * attempted: it has a CallSid). `completed` is closed by the relay's close when a session is bound; with none ever bound, the
   * call was answered without a conversation.
   */
  async onStatus(callId: string, p: { callSid: string; status: string; durationSec: number; to: string | null }): Promise<boolean> {
    const { repo } = this.d;
    const row = repo.callById(callId);
    if (!row || (row.callSid !== null && row.callSid !== p.callSid)) return false;
    if (row.callSid === null) repo.setCallSid(callId, p.callSid);
    if (!FINAL.has(p.status)) return true;
    const answered = p.status === "completed";
    const l = this.live.get(callId);
    if (repo.recordEnd(callId, { durationSec: p.durationSec, endedAt: this.d.clock.now().toISOString() })) {
      // Unknown destination: priced at the higher (Vietnam) rate, so an estimate never under-counts the budget.
      this.d.spend.recordCall({ to: p.to || l?.to || "+84", durationSec: p.durationSec, answered });
    }
    const fresh = repo.callById(callId) ?? row;
    if (!answered) {
      this.forget(callId);
      await this.d.callEnd.unanswered(fresh, "no_answer");
      return true;
    }
    if (l?.binding) {
      // The relay's close stores the verdict; if that close never comes, the ending runs after a grace period.
      if (!l.closeGrace) {
        l.closeGrace = setTimeout(() => {
          this.relayClosed(callId).catch((err: unknown) => this.logError(callId, err, "call ending after the close grace failed"));
        }, this.d.relayCloseGraceMs ?? RELAY_CLOSE_GRACE_MS);
        l.closeGrace.unref?.();
      }
      return true;
    }
    this.forget(callId);
    if (fresh.outcome === null) await this.d.callEnd.answeredWithoutConversation(fresh);
    return true;
  }

  /** The relay session closed. Runs the engine's ending once, unless a machine already closed the call. Never rejects. */
  async relayClosed(callId: string): Promise<void> {
    const l = this.live.get(callId);
    if (!l?.binding) return;
    const { binding, amd } = l;
    this.forget(callId);
    if (amd === "machine") return;
    try {
      await binding.end();
    } catch (err) {
      this.logError(callId, err, "call ending failed");
    }
  }

  /**
   * Spend for a call the sweep closes (its final status, which carries the duration, was lost): the time from dialing to now,
   * capped at Twilio's time limit, billed as answered when anything was said (turns stored), else as a ring only ($0, as an
   * unanswered call's duration is 0). Written once, like a status callback's, so a late status never bills it twice.
   */
  meterLost(call: CallRow, to: string | null): void {
    const { repo } = this.d;
    const now = this.d.clock.now();
    const from = call.startedAt ?? call.claimedAt;
    const elapsed = from ? Math.min(TIME_LIMIT_SEC, Math.max(0, (now.getTime() - Date.parse(from)) / 1000)) : TIME_LIMIT_SEC;
    const answered = repo.turnsFor(call.id).length > 0;
    const durationSec = answered ? elapsed : 0;
    if (repo.recordEnd(call.id, { durationSec, endedAt: now.toISOString() })) {
      this.d.spend.recordCall({ to: to || this.live.get(call.id)?.to || "+84", durationSec, answered });
    }
  }

  /**
   * The tick found this dialed call still open long after Twilio's time limit (its callbacks were lost). Runs the bound engine's
   * ending if this process has one and returns true; otherwise forgets the call and returns false (the caller closes it from the turns).
   */
  async closeLost(callId: string): Promise<boolean> {
    const l = this.live.get(callId);
    if (l?.binding && l.amd !== "machine") {
      await this.relayClosed(callId);
      return true;
    }
    this.forget(callId);
    return false;
  }

  private logError(callId: string, err: unknown, msg: string): void {
    try {
      this.d.log.error({ callId, err: err instanceof Error ? err.message : "error" }, msg);
    } catch {
      // logging must never throw from a timer
    }
  }

  private human(l: Live): void {
    if (l.amd !== "pending") return;
    l.amd = "human";
    this.clearFallback(l);
    l.binding?.release();
  }

  private clearFallback(l: Live): void {
    if (l.fallback) clearTimeout(l.fallback);
    l.fallback = null;
  }

  private forget(callId: string): void {
    const l = this.live.get(callId);
    if (l) {
      this.clearFallback(l);
      if (l.closeGrace) clearTimeout(l.closeGrace);
    }
    this.live.delete(callId);
  }
}

const GREETING_WORDS = new Set([
  "hello", "hi", "hey", "hallo", "yes", "yeah", "yep", "speaking", "who", "whos", "is", "this", "it", "the", "there",
  "alo", "allo", "alô", "a", "à", "lô", "lo", "dạ", "vâng", "ai", "đấy", "đó", "ạ",
]);
const GREETING_START = new Set(["hello", "hi", "hey", "hallo", "yes", "yeah", "yep", "speaking", "alo", "allo", "alô", "a", "à", "dạ", "vâng", "ai"]);

/**
 * "Hello?", "Hi, who's this?", "A lô, ai đấy?", "Dạ alo": what a person says on picking up, and not how a voicemail greeting
 * starts ("Hi, you've reached…", "Thuê bao quý khách…" run longer). At most four words, every one of them a greeting word.
 */
export function isShortGreeting(text: string): boolean {
  const words = text.toLowerCase().normalize("NFC").replace(/['’]/g, "").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 4 && GREETING_START.has(words[0]!) && words.every((w) => GREETING_WORDS.has(w));
}
